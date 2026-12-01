import { describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { handleInboundEmail } from "../src/worker/email/inbound";
import { normalizeSubject, parsePlusAddress } from "../src/worker/email/threading";
import type { Env } from "../src/worker/env";

const typedEnv = env as unknown as Env;

function makeRawEmailMessage(
  from: string,
  to: string,
  rawMime: string,
): ForwardableEmailMessage {
  const bytes = new TextEncoder().encode(rawMime);
  const raw = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const headers = new Headers();
  return {
    from,
    to,
    headers,
    raw,
    rawSize: bytes.byteLength,
    setReject: vi.fn(),
    forward: vi.fn(),
    reply: vi.fn(),
  } as unknown as ForwardableEmailMessage;
}

describe("inbound email pipeline & threading", () => {
  it("normalizes Re:/Fwd:/[tag] subjects and parses plus-addresses", () => {
    expect(normalizeSubject("Re: Fwd: [cmail]   Hello   World ")).toBe("hello world");
    expect(parsePlusAddress("Pranav+GitHub@Example.com")).toEqual({
      baseAddress: "pranav@example.com",
      tag: "github",
    });
    expect(parsePlusAddress("plain@example.com")).toEqual({
      baseAddress: "plain@example.com",
      tag: null,
    });
  });

  it("archives raw MIME + attachment to R2, indexes in D1/FTS5, threads replies, and auto-labels plus tags", async () => {
    const queueSend = vi.fn().mockResolvedValue(undefined);
    const testEnv: Env = {
      ...typedEnv,
      JOBS_QUEUE: { send: queueSend } as unknown as Env["JOBS_QUEUE"],
    };

    const boundary = "----=_Part_12345";
    const firstMime = [
      "From: Alice <alice@sender.org>",
      "To: pranav+github@example.com",
      "Subject: [cmail] Welcome aboard",
      "Message-ID: <msg-first@sender.org>",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hello Pranav, see the attached release notes.",
      `--${boundary}`,
      'Content-Type: text/plain; name="note.txt"',
      'Content-Disposition: attachment; filename="note.txt"',
      "",
      "Release v1.0 notes",
      `--${boundary}--`,
    ].join("\r\n");

    const first = await handleInboundEmail(
      makeRawEmailMessage("alice@sender.org", "pranav+github@example.com", firstMime),
      testEnv,
    );

    // Raw MIME persisted to R2
    const rawObj = await typedEnv.MAIL_BUCKET!.get(`blobs/${first.messageId}/raw.eml`);
    expect(rawObj).not.toBeNull();
    expect(await rawObj!.text()).toContain("Welcome aboard");

    // Attachment persisted to R2 & D1
    const attRow = await typedEnv.DB.prepare(
      "SELECT filename, r2_key FROM attachments WHERE message_id = ?",
    )
      .bind(first.messageId)
      .first<{ filename: string; r2_key: string }>();
    expect(attRow?.filename).toBe("note.txt");
    const attObj = await typedEnv.MAIL_BUCKET!.get(attRow!.r2_key);
    expect(await attObj!.text()).toContain("Release v1.0 notes");

    // FTS5 indexed
    const fts = await typedEnv.DB.prepare(
      "SELECT thread_id FROM messages_fts WHERE messages_fts MATCH ?",
    )
      .bind("release")
      .first<{ thread_id: string }>();
    expect(fts?.thread_id).toBe(first.threadId);

    // Plus-address auto-label created & attached
    const label = await typedEnv.DB.prepare(
      `SELECT l.name FROM labels l
       JOIN thread_labels tl ON tl.label_id = l.id
       WHERE tl.thread_id = ?`,
    )
      .bind(first.threadId)
      .first<{ name: string }>();
    expect(label?.name).toBe("github");

    // Queue enqueued
    expect(queueSend).toHaveBeenCalledWith({
      type: "enrich_message",
      messageId: first.messageId,
      threadId: first.threadId,
      mailboxId: first.mailboxId,
    });

    // Reply threads into the exact same thread_id via In-Reply-To
    const replyMime = [
      "From: Alice <alice@sender.org>",
      "To: pranav@example.com",
      "Subject: Re: [cmail] Welcome aboard",
      "Message-ID: <msg-second@sender.org>",
      "In-Reply-To: <msg-first@sender.org>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Following up on the notes!",
    ].join("\r\n");

    const second = await handleInboundEmail(
      makeRawEmailMessage("alice@sender.org", "pranav@example.com", replyMime),
      testEnv,
    );
    expect(second.threadId).toBe(first.threadId);

    const thread = await typedEnv.DB.prepare(
      "SELECT message_count, unread_count FROM threads WHERE id = ?",
    )
      .bind(first.threadId)
      .first<{ message_count: number; unread_count: number }>();
    expect(thread).toEqual({ message_count: 2, unread_count: 2 });

    // Move thread to 'sent' (simulating an outbound-originated thread) and verify
    // an inbound reply moves it back to 'inbox'.
    await typedEnv.DB.prepare("UPDATE threads SET folder = 'sent' WHERE id = ?")
      .bind(first.threadId)
      .run();

    const thirdReplyMime = [
      "From: Alice <alice@sender.org>",
      "To: pranav@example.com",
      "Subject: Re: [cmail] Welcome aboard",
      "Message-ID: <msg-third@sender.org>",
      "In-Reply-To: <msg-second@sender.org>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Got your reply, thanks!",
    ].join("\r\n");

    const third = await handleInboundEmail(
      makeRawEmailMessage("alice@sender.org", "pranav@example.com", thirdReplyMime),
      testEnv,
    );
    expect(third.threadId).toBe(first.threadId);

    const movedThread = await typedEnv.DB.prepare(
      "SELECT folder, message_count, unread_count FROM threads WHERE id = ?",
    )
      .bind(first.threadId)
      .first<{ folder: string; message_count: number; unread_count: number }>();
    expect(movedThread).toEqual({
      folder: "inbox",
      message_count: 3,
      unread_count: 3,
    });
  });
});
