import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import type { Env } from "../src/worker/env";

const typedEnv = env as unknown as Env;

describe("D1 schema & FTS5", () => {
  it("creates all core tables and supports FTS5 full-text search", async () => {
    const tables = await typedEnv.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    ).all<{ name: string }>();

    const names = tables.results.map((r) => r.name);
    for (const expected of [
      "mailboxes",
      "threads",
      "messages",
      "messages_fts",
      "attachments",
      "labels",
      "thread_labels",
      "api_tokens",
      "approval_queue",
      "agent_audit_log",
    ]) {
      expect(names).toContain(expected);
    }

    await typedEnv.DB.batch([
      typedEnv.DB.prepare(
        "INSERT INTO mailboxes (id, address, display_name, is_default) VALUES (?, ?, ?, 1)",
      ).bind("mb-1", "me@example.com", "Me"),
      typedEnv.DB.prepare(
        "INSERT INTO threads (id, mailbox_id, subject, normalized_subject, snippet, last_message_at, message_count, unread_count) VALUES (?, ?, ?, ?, ?, ?, 1, 1)",
      ).bind("th-1", "mb-1", "Cloudflare Invoice #42", "cloudflare invoice #42", "Attached invoice", "2026-12-01T00:00:00Z"),
      typedEnv.DB.prepare(
        "INSERT INTO messages (id, thread_id, mailbox_id, direction, from_address, subject, text_body, r2_raw_key, received_at) VALUES (?, ?, ?, 'inbound', ?, ?, ?, ?, ?)",
      ).bind(
        "msg-1",
        "th-1",
        "mb-1",
        "billing@cloudflare.com",
        "Cloudflare Invoice #42",
        "Here is your monthly invoice for Workers.",
        "blobs/msg-1/raw.eml",
        "2026-12-01T00:00:00Z",
      ),
      typedEnv.DB.prepare(
        "INSERT INTO messages_fts (message_id, thread_id, subject, from_address, to_addresses, text_body) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(
        "msg-1",
        "th-1",
        "Cloudflare Invoice #42",
        "billing@cloudflare.com",
        "me@example.com",
        "Here is your monthly invoice for Workers.",
      ),
    ]);

    const fts = await typedEnv.DB.prepare(
      "SELECT message_id, thread_id FROM messages_fts WHERE messages_fts MATCH ?",
    )
      .bind("invoice")
      .all<{ message_id: string; thread_id: string }>();

    expect(fts.results).toEqual([{ message_id: "msg-1", thread_id: "th-1" }]);
  });
});
