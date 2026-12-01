import { describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import type { Env } from "../src/worker/env";
import type { QueueJobMessage, ThreadRecord, MessageRecord } from "../src/shared/types";
import { handleQueueBatch, processQueueJob } from "../src/worker/queue/consumer";

const typedEnv = env as unknown as Env;

async function seedThreadAndMessage(opts: {
  mailboxId: string;
  address: string;
  threadId: string;
  messageId: string;
  rfcMessageId?: string | null;
  folder?: string;
  spamOverride?: number;
  subject?: string;
  textBody?: string;
}) {
  await typedEnv.DB.batch([
    typedEnv.DB.prepare(
      "INSERT OR IGNORE INTO mailboxes (id, address, display_name, is_default) VALUES (?, ?, ?, 1)",
    ).bind(opts.mailboxId, opts.address, "Test User"),
    typedEnv.DB.prepare(
      "INSERT INTO threads (id, mailbox_id, subject, normalized_subject, snippet, last_message_at, message_count, unread_count, folder, spam_override) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)",
    ).bind(
      opts.threadId,
      opts.mailboxId,
      opts.subject ?? "Quarterly Planning",
      (opts.subject ?? "Quarterly Planning").toLowerCase(),
      "Please review the Q4 plan.",
      "2026-12-01T10:00:00Z",
      opts.folder ?? "inbox",
      opts.spamOverride ?? 0,
    ),
    typedEnv.DB.prepare(
      "INSERT INTO messages (id, thread_id, mailbox_id, rfc_message_id, direction, delivery_status, from_address, from_name, subject, text_body, r2_raw_key, received_at) VALUES (?, ?, ?, ?, 'inbound', 'queued', ?, ?, ?, ?, ?, ?)",
    ).bind(
      opts.messageId,
      opts.threadId,
      opts.mailboxId,
      opts.rfcMessageId ?? `<${opts.messageId}@example.com>`,
      "alice@partner.com",
      "Alice",
      opts.subject ?? "Quarterly Planning",
      opts.textBody ?? "Please review the Q4 plan and reply by Friday.",
      `blobs/${opts.messageId}/raw.eml`,
      "2026-12-01T10:00:00Z",
    ),
  ]);
}

function createEnvWithMockAi(
  runImpl: (...args: unknown[]) => Promise<unknown>,
  gatewayId?: string,
): { mockEnv: Env; aiRun: ReturnType<typeof vi.fn> } {
  const aiRun = vi.fn(runImpl);
  const mockEnv: Env = {
    ...typedEnv,
    AI: { run: aiRun } as unknown as Ai,
    AI_GATEWAY_ID: gatewayId,
  };
  return { mockEnv, aiRun };
}

describe("Queue consumer", () => {
  it("enriches message, updates thread AI fields, and passes AI Gateway option when configured", async () => {
    await seedThreadAndMessage({
      mailboxId: "mb-enrich-1",
      address: "enrich1@example.com",
      threadId: "th-enrich-1",
      messageId: "msg-enrich-1",
    });

    const { mockEnv, aiRun } = createEnvWithMockAi(
      async () => ({
        response:
          '```json\n{"summary": "Alice asks for a Q4 plan review.", "actions": ["Review Q4 plan", "Reply by Friday"], "spam_score": 0.08}\n```',
      }),
      "cmail-gateway",
    );

    const ack = vi.fn();
    const retry = vi.fn();
    const batch = {
      queue: "cmail-jobs",
      messages: [
        {
          id: "q-1",
          timestamp: new Date(),
          attempts: 1,
          body: {
            type: "enrich_message",
            messageId: "msg-enrich-1",
            threadId: "th-enrich-1",
            mailboxId: "mb-enrich-1",
          } satisfies QueueJobMessage,
          ack,
          retry,
        },
      ],
      ackAll: vi.fn(),
      retryAll: vi.fn(),
    } as unknown as MessageBatch<QueueJobMessage>;

    await handleQueueBatch(batch, mockEnv);

    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();

    expect(aiRun).toHaveBeenCalledTimes(1);
    const [model, input, options] = aiRun.mock.calls[0];
    expect(model).toBe("@cf/meta/llama-3.1-8b-instruct");
    expect(input).toHaveProperty("messages");
    expect(options).toEqual({ gateway: { id: "cmail-gateway" } });

    const thread = await typedEnv.DB.prepare(
      "SELECT ai_summary, ai_actions_json, spam_score, folder FROM threads WHERE id = ?",
    )
      .bind("th-enrich-1")
      .first<Pick<ThreadRecord, "ai_summary" | "ai_actions_json" | "spam_score" | "folder">>();

    expect(thread).toEqual({
      ai_summary: "Alice asks for a Q4 plan review.",
      ai_actions_json: JSON.stringify(["Review Q4 plan", "Reply by Friday"]),
      spam_score: 0.08,
      folder: "inbox",
    });
  });

  it("moves inbox thread to spam when spam_score >= 0.85 and spam_override is 0", async () => {
    await seedThreadAndMessage({
      mailboxId: "mb-spam-1",
      address: "spam1@example.com",
      threadId: "th-spam-1",
      messageId: "msg-spam-1",
      subject: "WIN A FREE PRIZE NOW",
      textBody: "Click here immediately to claim your wire transfer.",
      spamOverride: 0,
    });

    const { mockEnv } = createEnvWithMockAi(async () => ({
      response: JSON.stringify({
        summary: "Phishing prize claim email.",
        actions: [],
        spam_score: 0.96,
      }),
    }));

    await processQueueJob(
      {
        type: "enrich_message",
        messageId: "msg-spam-1",
        threadId: "th-spam-1",
        mailboxId: "mb-spam-1",
      },
      mockEnv,
    );

    const thread = await typedEnv.DB.prepare(
      "SELECT folder, spam_score FROM threads WHERE id = ?",
    )
      .bind("th-spam-1")
      .first<Pick<ThreadRecord, "folder" | "spam_score">>();

    expect(thread?.folder).toBe("spam");
    expect(thread?.spam_score).toBe(0.96);
  });

  it("keeps thread in inbox when spam_score >= 0.85 but spam_override is 1", async () => {
    await seedThreadAndMessage({
      mailboxId: "mb-spam-2",
      address: "spam2@example.com",
      threadId: "th-spam-2",
      messageId: "msg-spam-2",
      subject: "Promotional newsletter user wanted",
      spamOverride: 1,
    });

    const { mockEnv } = createEnvWithMockAi(async () => ({
      response: JSON.stringify({
        summary: "Marketing blast.",
        actions: [],
        spam_score: 0.92,
      }),
    }));

    await processQueueJob(
      {
        type: "enrich_message",
        messageId: "msg-spam-2",
        threadId: "th-spam-2",
        mailboxId: "mb-spam-2",
      },
      mockEnv,
    );

    const thread = await typedEnv.DB.prepare(
      "SELECT folder, spam_score, ai_summary FROM threads WHERE id = ?",
    )
      .bind("th-spam-2")
      .first<Pick<ThreadRecord, "folder" | "spam_score" | "ai_summary">>();

    expect(thread?.folder).toBe("inbox");
    expect(thread?.spam_score).toBe(0.92);
    expect(thread?.ai_summary).toBe("Marketing blast.");
  });

  it("handles malformed AI response without throwing or corrupting the thread", async () => {
    await seedThreadAndMessage({
      mailboxId: "mb-bad-ai",
      address: "badai@example.com",
      threadId: "th-bad-ai",
      messageId: "msg-bad-ai",
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { mockEnv } = createEnvWithMockAi(async () => ({
        response: "Sorry, I cannot produce JSON right now {broken",
      }));

      await expect(
        processQueueJob(
          {
            type: "enrich_message",
            messageId: "msg-bad-ai",
            threadId: "th-bad-ai",
            mailboxId: "mb-bad-ai",
          },
          mockEnv,
        ),
      ).resolves.toBeUndefined();

      expect(warnSpy).toHaveBeenCalled();

      const thread = await typedEnv.DB.prepare(
        "SELECT ai_summary, ai_actions_json, spam_score, folder FROM threads WHERE id = ?",
      )
        .bind("th-bad-ai")
        .first<Pick<ThreadRecord, "ai_summary" | "ai_actions_json" | "spam_score" | "folder">>();

      expect(thread).toEqual({
        ai_summary: null,
        ai_actions_json: null,
        spam_score: null,
        folder: "inbox",
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("updates delivery_status for email.delivered and email.bounced events", async () => {
    await seedThreadAndMessage({
      mailboxId: "mb-deliv-1",
      address: "deliv@example.com",
      threadId: "th-deliv-1",
      messageId: "msg-deliv-1",
      rfcMessageId: "<rfc-delivered-1@example.com>",
    });

    await seedThreadAndMessage({
      mailboxId: "mb-deliv-1",
      address: "deliv@example.com",
      threadId: "th-deliv-2",
      messageId: "msg-deliv-2",
      rfcMessageId: "<rfc-bounced-2@example.com>",
    });

    // Match by rfc_message_id for email.delivered
    await processQueueJob(
      {
        type: "email.delivered",
        messageId: "<rfc-delivered-1@example.com>",
      },
      typedEnv,
    );

    // Match by message id for email.bounced
    await processQueueJob(
      {
        type: "email.bounced",
        messageId: "msg-deliv-2",
        reason: "550 User unknown",
      },
      typedEnv,
    );

    const msg1 = await typedEnv.DB.prepare(
      "SELECT delivery_status FROM messages WHERE id = ?",
    )
      .bind("msg-deliv-1")
      .first<Pick<MessageRecord, "delivery_status">>();

    const msg2 = await typedEnv.DB.prepare(
      "SELECT delivery_status FROM messages WHERE id = ?",
    )
      .bind("msg-deliv-2")
      .first<Pick<MessageRecord, "delivery_status">>();

    expect(msg1?.delivery_status).toBe("delivered");
    expect(msg2?.delivery_status).toBe("bounced");
  });
});
