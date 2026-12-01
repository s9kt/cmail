import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { Hono } from "hono";
import type { Env, EmailMessageBuilderInput } from "../src/worker/env";
import type {
  ApprovalRecord,
  MessageRecord,
  Scope,
  ThreadRecord,
} from "../src/shared/types";
import { sha256Hex, type AppVariables } from "../src/worker/middleware/auth";
import { sendRoutes } from "../src/worker/routes/send";
import { approvalRoutes } from "../src/worker/routes/approvals";

const baseEnv = env as unknown as Env;

function createTestApp() {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
  app.route("/api/v1", sendRoutes);
  app.route("/api/v1", approvalRoutes);
  return app;
}

async function seedAgentToken(params: {
  id: string;
  name: string;
  rawToken: string;
  scopes: Scope[];
  allowedAddresses?: string[] | null;
}) {
  const hash = await sha256Hex(params.rawToken);
  await baseEnv.DB.prepare(
    `INSERT INTO api_tokens (id, name, token_hash, token_prefix, scopes_json, allowed_addresses_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      params.id,
      params.name,
      hash,
      params.rawToken.slice(0, 12),
      JSON.stringify(params.scopes),
      params.allowedAddresses ? JSON.stringify(params.allowedAddresses) : null,
    )
    .run();
}

describe("outbound email & approval queue", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await baseEnv.DB.exec(
      "DELETE FROM approval_queue; DELETE FROM agent_audit_log; DELETE FROM messages_fts; DELETE FROM messages; DELETE FROM threads; DELETE FROM mailboxes; DELETE FROM api_tokens;",
    );
  });

  it("dispatches human direct send via env.EMAIL.send with threading headers, D1 + FTS5 + R2 archival", async () => {
    const emailSendMock = vi.fn(async (_msg: EmailMessageBuilderInput) => ({
      messageId: "<sent-msg-001@example.com>",
    }));
    const testEnv: Env = {
      ...baseEnv,
      EMAIL: { send: emailSendMock },
    };

    const app = createTestApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Dev-User": "founder@example.com",
        },
        body: JSON.stringify({
          from: "founder@example.com",
          to: ["alice@partner.com"],
          cc: ["bob@partner.com"],
          subject: "Re: Q4 Roadmap",
          textBody: "Here is the updated Q4 roadmap.",
          htmlBody: "<p>Here is the updated Q4 roadmap.</p>",
          inReplyTo: "<orig-001@partner.com>",
          references: ["<root-000@partner.com>", "<orig-001@partner.com>"],
        }),
      }),
      testEnv,
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      status: string;
      messageId: string;
      threadId: string;
      rfcMessageId: string;
    };
    expect(body.status).toBe("sent");
    expect(body.rfcMessageId).toBe("<sent-msg-001@example.com>");
    expect(body.messageId).toBeTruthy();
    expect(body.threadId).toBeTruthy();

    // Verify Cloudflare Email Service payload and allowlisted headers only
    expect(emailSendMock).toHaveBeenCalledTimes(1);
    const sentPayload = emailSendMock.mock.calls[0][0];
    expect(sentPayload.from).toBe("founder@example.com");
    expect(sentPayload.to).toEqual(["alice@partner.com"]);
    expect(sentPayload.cc).toEqual(["bob@partner.com"]);
    expect(sentPayload.subject).toBe("Re: Q4 Roadmap");
    expect(sentPayload.text).toBe("Here is the updated Q4 roadmap.");
    expect(sentPayload.html).toBe("<p>Here is the updated Q4 roadmap.</p>");
    expect(sentPayload.headers).toEqual({
      "In-Reply-To": "<orig-001@partner.com>",
      References: "<root-000@partner.com> <orig-001@partner.com>",
    });
    expect(sentPayload.headers).not.toHaveProperty("Date");
    expect(sentPayload.headers).not.toHaveProperty("Message-ID");
    expect(sentPayload.headers).not.toHaveProperty("From");
    expect(sentPayload.headers).not.toHaveProperty("To");
    expect(sentPayload.headers).not.toHaveProperty("Subject");

    // Verify D1 message row
    const msgRow = await baseEnv.DB.prepare(
      "SELECT * FROM messages WHERE id = ?",
    )
      .bind(body.messageId)
      .first<MessageRecord>();
    expect(msgRow).not.toBeNull();
    expect(msgRow?.direction).toBe("outbound");
    expect(msgRow?.delivery_status).toBe("sent");
    expect(msgRow?.rfc_message_id).toBe("<sent-msg-001@example.com>");
    expect(msgRow?.in_reply_to).toBe("<orig-001@partner.com>");
    expect(msgRow?.r2_raw_key).toBe(`blobs/${body.messageId}/raw.eml`);

    // Verify D1 thread row
    const threadRow = await baseEnv.DB.prepare(
      "SELECT * FROM threads WHERE id = ?",
    )
      .bind(body.threadId)
      .first<ThreadRecord>();
    expect(threadRow).not.toBeNull();
    expect(threadRow?.folder).toBe("sent");
    expect(threadRow?.message_count).toBe(1);
    expect(threadRow?.normalized_subject).toBe("q4 roadmap");

    // Verify FTS5 index
    const ftsRow = await baseEnv.DB.prepare(
      "SELECT message_id, thread_id FROM messages_fts WHERE messages_fts MATCH ?",
    )
      .bind("roadmap")
      .first<{ message_id: string; thread_id: string }>();
    expect(ftsRow?.message_id).toBe(body.messageId);
    expect(ftsRow?.thread_id).toBe(body.threadId);

    // Verify R2 archival
    const r2Object = await baseEnv.MAIL_BUCKET!.get(
      `blobs/${body.messageId}/raw.eml`,
    );
    expect(r2Object).not.toBeNull();
    const rawEml = await r2Object!.text();
    expect(rawEml).toContain("From: founder@example.com");
    expect(rawEml).toContain("To: alice@partner.com");
    expect(rawEml).toContain("Cc: bob@partner.com");
    expect(rawEml).toContain("Message-ID: <sent-msg-001@example.com>");
    expect(rawEml).toContain("In-Reply-To: <orig-001@partner.com>");
    expect(rawEml).toContain("Here is the updated Q4 roadmap.");
  });

  it("queues agent with mail:send:approval as 202 pending_approval without calling env.EMAIL.send", async () => {
    const rawToken = "cmail_tok_agent_approval_001";
    await seedAgentToken({
      id: "agent-1",
      name: "Sales Assistant",
      rawToken,
      scopes: ["mail:read", "mail:send:approval"],
    });

    const otherToken = "cmail_tok_agent_other_002";
    await seedAgentToken({
      id: "agent-2",
      name: "Other Assistant",
      rawToken: otherToken,
      scopes: ["mail:read", "mail:send:approval"],
    });

    const emailSendMock = vi.fn(async () => ({
      messageId: "<should-not-send@example.com>",
    }));
    const testEnv: Env = {
      ...baseEnv,
      EMAIL: { send: emailSendMock },
      AGENT_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    };

    const app = createTestApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "sales@example.com",
          to: ["prospect@acme.com"],
          subject: "Following up on demo",
          textBody: "Would love to schedule a follow-up.",
          rationale: "Prospect requested pricing deck yesterday.",
        }),
      }),
      testEnv,
    );

    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      status: string;
      approvalId: string;
    };
    expect(body.status).toBe("pending_approval");
    expect(body.approvalId).toBeTruthy();
    expect(emailSendMock).not.toHaveBeenCalled();

    const row = await baseEnv.DB.prepare(
      "SELECT * FROM approval_queue WHERE id = ?",
    )
      .bind(body.approvalId)
      .first<ApprovalRecord>();
    expect(row).not.toBeNull();
    expect(row?.status).toBe("pending");
    expect(row?.actor_id).toBe("agent-1");
    expect(row?.rationale).toBe("Prospect requested pricing deck yesterday.");

    // Agent 1 sees their own approval; Agent 2 does not
    const listOwn = await app.fetch(
      new Request("http://localhost/api/v1/approvals?status=pending", {
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      testEnv,
    );
    expect(listOwn.status).toBe(200);
    const ownData = (await listOwn.json()) as { approvals: ApprovalRecord[] };
    expect(ownData.approvals).toHaveLength(1);
    expect(ownData.approvals[0].id).toBe(body.approvalId);

    const listOther = await app.fetch(
      new Request("http://localhost/api/v1/approvals?status=pending", {
        headers: { Authorization: `Bearer ${otherToken}` },
      }),
      testEnv,
    );
    expect(listOther.status).toBe(200);
    const otherData = (await listOther.json()) as {
      approvals: ApprovalRecord[];
    };
    expect(otherData.approvals).toHaveLength(0);
  });

  it("enforces agent allowedAddresses (403) and max 10 total recipients cap (400)", async () => {
    const rawToken = "cmail_tok_restricted_001";
    await seedAgentToken({
      id: "agent-restricted",
      name: "Restricted Agent",
      rawToken,
      scopes: ["mail:send:direct", "mail:draft"],
      allowedAddresses: ["support@example.com"],
    });

    const emailSendMock = vi.fn(async () => ({
      messageId: "<never@example.com>",
    }));
    const testEnv: Env = {
      ...baseEnv,
      EMAIL: { send: emailSendMock },
      AGENT_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    };

    const app = createTestApp();

    // Disallowed from address -> 403
    const forbiddenRes = await app.fetch(
      new Request("http://localhost/api/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "ceo@example.com",
          to: ["customer@acme.com"],
          subject: "Hello",
          textBody: "Unauthorized sender",
        }),
      }),
      testEnv,
    );
    expect(forbiddenRes.status).toBe(403);
    expect(emailSendMock).not.toHaveBeenCalled();

    // >10 total recipients (7 to + 4 cc = 11) -> 400
    const tooManyRes = await app.fetch(
      new Request("http://localhost/api/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "support@example.com",
          to: [
            "r1@acme.com",
            "r2@acme.com",
            "r3@acme.com",
            "r4@acme.com",
            "r5@acme.com",
            "r6@acme.com",
            "r7@acme.com",
          ],
          cc: ["c1@acme.com", "c2@acme.com", "c3@acme.com", "c4@acme.com"],
          subject: "Bulk blast",
          textBody: "Too many recipients",
        }),
      }),
      testEnv,
    );
    expect(tooManyRes.status).toBe(400);
    expect(emailSendMock).not.toHaveBeenCalled();

    // Draft endpoint also enforces allowedAddresses and creates a draft when allowed
    const draftForbidden = await app.fetch(
      new Request("http://localhost/api/v1/drafts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "ceo@example.com",
          to: ["customer@acme.com"],
          subject: "Draft",
          textBody: "Body",
        }),
      }),
      testEnv,
    );
    expect(draftForbidden.status).toBe(403);

    const draftOk = await app.fetch(
      new Request("http://localhost/api/v1/drafts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "support@example.com",
          to: ["customer@acme.com"],
          subject: "Support draft",
          textBody: "Draft response text",
        }),
      }),
      testEnv,
    );
    expect(draftOk.status).toBe(201);
    const draftBody = (await draftOk.json()) as {
      messageId: string;
      direction: string;
    };
    expect(draftBody.direction).toBe("draft");
    expect(emailSendMock).not.toHaveBeenCalled();
  });

  it("approves with edited subject/body (dispatches & updates status) and rejects without sending", async () => {
    const rawToken = "cmail_tok_agent_flow_001";
    await seedAgentToken({
      id: "agent-flow",
      name: "Triage Bot",
      rawToken,
      scopes: ["mail:read", "mail:send:approval"],
    });

    const emailSendMock = vi.fn(async (_msg: EmailMessageBuilderInput) => ({
      messageId: "<approved-msg-001@example.com>",
    }));
    const testEnv: Env = {
      ...baseEnv,
      EMAIL: { send: emailSendMock },
      AGENT_RATE_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    };

    const app = createTestApp();

    // Queue first approval (to be approved with edits)
    const queue1 = await app.fetch(
      new Request("http://localhost/api/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "hello@example.com",
          to: ["vip@client.com"],
          subject: "Draft Subject",
          textBody: "Original agent text.",
        }),
      }),
      testEnv,
    );
    expect(queue1.status).toBe(202);
    const { approvalId: approval1Id } = (await queue1.json()) as {
      approvalId: string;
    };

    // Queue second approval (to be rejected)
    const queue2 = await app.fetch(
      new Request("http://localhost/api/v1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          from: "hello@example.com",
          to: ["other@client.com"],
          subject: "Unwanted Email",
          textBody: "Should be rejected.",
        }),
      }),
      testEnv,
    );
    expect(queue2.status).toBe(202);
    const { approvalId: approval2Id } = (await queue2.json()) as {
      approvalId: string;
    };

    // Non-admin agent cannot approve
    const agentApproveRes = await app.fetch(
      new Request(`http://localhost/api/v1/approvals/${approval1Id}/approve`, {
        method: "POST",
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      testEnv,
    );
    expect(agentApproveRes.status).toBe(403);
    expect(emailSendMock).not.toHaveBeenCalled();

    // Human approves #1 with edited subject & body
    const approveRes = await app.fetch(
      new Request(`http://localhost/api/v1/approvals/${approval1Id}/approve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Dev-User": "founder@example.com",
        },
        body: JSON.stringify({
          subject: "Polished Final Subject",
          textBody: "Human-edited final body.",
          htmlBody: "<p>Human-edited final body.</p>",
        }),
      }),
      testEnv,
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      approvalId: string;
      status: string;
      messageId: string;
      rfcMessageId: string;
    };
    expect(approveBody.status).toBe("approved");
    expect(approveBody.rfcMessageId).toBe("<approved-msg-001@example.com>");

    expect(emailSendMock).toHaveBeenCalledTimes(1);
    const sentPayload = emailSendMock.mock.calls[0][0];
    expect(sentPayload.subject).toBe("Polished Final Subject");
    expect(sentPayload.text).toBe("Human-edited final body.");
    expect(sentPayload.html).toBe("<p>Human-edited final body.</p>");

    const approvedRow = await baseEnv.DB.prepare(
      "SELECT * FROM approval_queue WHERE id = ?",
    )
      .bind(approval1Id)
      .first<ApprovalRecord>();
    expect(approvedRow?.status).toBe("approved");
    expect(approvedRow?.reviewed_at).toBeTruthy();
    expect(approvedRow?.sent_message_id).toBe(approveBody.messageId);

    // Human rejects #2 -> status becomes rejected without sending
    const rejectRes = await app.fetch(
      new Request(`http://localhost/api/v1/approvals/${approval2Id}/reject`, {
        method: "POST",
        headers: { "X-Dev-User": "founder@example.com" },
      }),
      testEnv,
    );
    expect(rejectRes.status).toBe(200);
    const rejectBody = (await rejectRes.json()) as {
      approvalId: string;
      status: string;
    };
    expect(rejectBody.status).toBe("rejected");
    expect(emailSendMock).toHaveBeenCalledTimes(1);

    const rejectedRow = await baseEnv.DB.prepare(
      "SELECT * FROM approval_queue WHERE id = ?",
    )
      .bind(approval2Id)
      .first<ApprovalRecord>();
    expect(rejectedRow?.status).toBe("rejected");
    expect(rejectedRow?.reviewed_at).toBeTruthy();
    expect(rejectedRow?.sent_message_id).toBeNull();
  });
});
