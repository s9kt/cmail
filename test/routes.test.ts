import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { Hono } from "hono";
import type { Env } from "../src/worker/env";
import {
  authMiddleware,
  sha256Hex,
  type AppVariables,
} from "../src/worker/middleware/auth";
import { threadRoutes } from "../src/worker/routes/threads";
import { searchRoutes } from "../src/worker/routes/search";
import { tokenRoutes } from "../src/worker/routes/tokens";
import { exportRoutes } from "../src/worker/routes/export";

const typedEnv = env as unknown as Env;

function createApp() {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
  app.use("/api/v1/*", authMiddleware);
  app.route("/api/v1", threadRoutes);
  app.route("/api/v1", searchRoutes);
  app.route("/api/v1", tokenRoutes);
  app.route("/api/v1", exportRoutes);
  return app;
}

const humanHeaders = { "X-Dev-User": "founder@example.com" };

async function seedFixture() {
  await typedEnv.DB.batch([
    typedEnv.DB.prepare("DELETE FROM agent_audit_log"),
    typedEnv.DB.prepare("DELETE FROM approval_queue"),
    typedEnv.DB.prepare("DELETE FROM api_tokens"),
    typedEnv.DB.prepare("DELETE FROM thread_labels"),
    typedEnv.DB.prepare("DELETE FROM labels"),
    typedEnv.DB.prepare("DELETE FROM attachments"),
    typedEnv.DB.prepare("DELETE FROM messages_fts"),
    typedEnv.DB.prepare("DELETE FROM messages"),
    typedEnv.DB.prepare("DELETE FROM threads"),
    typedEnv.DB.prepare("DELETE FROM mailboxes"),
  ]);

  await typedEnv.DB.batch([
    typedEnv.DB.prepare(
      "INSERT INTO mailboxes (id, address, display_name, is_default) VALUES (?, ?, ?, 1)",
    ).bind("mb-1", "founder@example.com", "Founder"),
    typedEnv.DB.prepare(
      `INSERT INTO threads (id, mailbox_id, subject, normalized_subject, snippet, last_message_at, message_count, unread_count, is_starred, folder)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      "th-1",
      "mb-1",
      "Cloudflare Invoice #42",
      "cloudflare invoice #42",
      "Monthly Workers invoice",
      "2026-12-01T10:00:00Z",
      2,
      1,
      0,
      "inbox",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO threads (id, mailbox_id, subject, normalized_subject, snippet, last_message_at, message_count, unread_count, is_starred, folder)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      "th-2",
      "mb-1",
      "Archived Design Notes",
      "archived design notes",
      "Specs attached",
      "2026-12-01T12:00:00Z",
      1,
      0,
      1,
      "archive",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO messages (id, thread_id, mailbox_id, rfc_message_id, direction, from_address, from_name, to_json, subject, text_body, r2_raw_key, size_bytes, is_read, received_at)
       VALUES (?, ?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      "msg-1",
      "th-1",
      "mb-1",
      "<msg-1@cloudflare.com>",
      "billing@cloudflare.com",
      "Cloudflare Billing",
      JSON.stringify(["founder@example.com"]),
      "Cloudflare Invoice #42",
      "Here is your monthly invoice for Cloudflare Workers and R2 storage.",
      "blobs/msg-1/raw.eml",
      256,
      1,
      "2026-12-01T09:00:00Z",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO messages (id, thread_id, mailbox_id, rfc_message_id, direction, from_address, from_name, to_json, subject, text_body, r2_raw_key, size_bytes, is_read, received_at)
       VALUES (?, ?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      "msg-2",
      "th-1",
      "mb-1",
      "<msg-2@cloudflare.com>",
      "billing@cloudflare.com",
      "Cloudflare Billing",
      JSON.stringify(["founder@example.com"]),
      "Re: Cloudflare Invoice #42",
      "Reminder: payment is due next Friday.",
      "blobs/msg-2/missing.eml",
      128,
      0,
      "2026-12-01T10:00:00Z",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO messages (id, thread_id, mailbox_id, rfc_message_id, direction, from_address, from_name, to_json, subject, text_body, r2_raw_key, size_bytes, is_read, received_at)
       VALUES (?, ?, ?, ?, 'inbound', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      "msg-3",
      "th-2",
      "mb-1",
      "<msg-3@design.io>",
      "alex@design.io",
      "Alex",
      JSON.stringify(["founder@example.com"]),
      "Archived Design Notes",
      "Updated typography and layout specs.",
      "blobs/msg-3/raw.eml",
      140,
      1,
      "2026-12-01T12:00:00Z",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO messages_fts (message_id, thread_id, subject, from_address, to_addresses, text_body)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      "msg-1",
      "th-1",
      "Cloudflare Invoice #42",
      "billing@cloudflare.com",
      "founder@example.com",
      "Here is your monthly invoice for Cloudflare Workers and R2 storage.",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO messages_fts (message_id, thread_id, subject, from_address, to_addresses, text_body)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      "msg-3",
      "th-2",
      "Archived Design Notes",
      "alex@design.io",
      "founder@example.com",
      "Updated typography and layout specs.",
    ),
    typedEnv.DB.prepare(
      `INSERT INTO attachments (id, message_id, filename, content_type, size_bytes, r2_key)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind("att-1", "msg-1", "invoice-42.pdf", "application/pdf", 11, "attachments/att-1/invoice-42.pdf"),
    typedEnv.DB.prepare(
      "INSERT INTO labels (id, mailbox_id, name, color) VALUES (?, ?, ?, ?)",
    ).bind("lbl-1", "mb-1", "finance", "#10b981"),
    typedEnv.DB.prepare(
      "INSERT INTO thread_labels (thread_id, label_id) VALUES (?, ?)",
    ).bind("th-1", "lbl-1"),
    typedEnv.DB.prepare(
      `INSERT INTO approval_queue (id, actor_id, actor_name, thread_id, from_address, to_json, subject, text_body, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
    ).bind(
      "appr-1",
      "tok-agent",
      "Triage Bot",
      "th-1",
      "founder@example.com",
      JSON.stringify(["billing@cloudflare.com"]),
      "Re: Cloudflare Invoice #42",
      "Thanks, received!",
    ),
  ]);

  await typedEnv.MAIL_BUCKET!.put("attachments/att-1/invoice-42.pdf", "%PDF-1.4\n42");
  await typedEnv.MAIL_BUCKET!.put(
    "blobs/msg-1/raw.eml",
    "From: billing@cloudflare.com\nTo: founder@example.com\nSubject: Cloudflare Invoice #42\n\nRaw R2 invoice body.\nFrom inside body line.",
  );
  await typedEnv.MAIL_BUCKET!.put(
    "blobs/msg-3/raw.eml",
    "From: alex@design.io\nTo: founder@example.com\nSubject: Archived Design Notes\n\nDesign notes body.",
  );
}

describe("mailbox REST routes", () => {
  beforeEach(async () => {
    await seedFixture();
  });

  it("GET /mailboxes returns mailboxes, pending approval count, and unread counts per folder", async () => {
    const app = createApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/mailboxes", { headers: humanHeaders }),
      typedEnv,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      mailboxes: { id: string; address: string }[];
      pendingApprovals: number;
      unreadCounts: Record<string, number>;
    };
    expect(body.mailboxes).toHaveLength(1);
    expect(body.mailboxes[0].address).toBe("founder@example.com");
    expect(body.pendingApprovals).toBe(1);
    expect(body.unreadCounts.inbox).toBe(1);
    expect(body.unreadCounts.archive).toBe(0);
  });

  it("POST /mailboxes creates a mailbox on PRIMARY_DOMAIN, rejects duplicates, and GET /mailboxes filters unreadCounts by mailboxId", async () => {
    const app = createApp();

    const createRes = await app.fetch(
      new Request("http://localhost/api/v1/mailboxes", {
        method: "POST",
        headers: { ...humanHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ localPart: "support", displayName: "Support Team" }),
      }),
      typedEnv,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      mailbox: { id: string; address: string; display_name: string; is_default: number };
    };
    expect(created.mailbox.address).toBe("support@example.com");
    expect(created.mailbox.display_name).toBe("Support Team");
    expect(created.mailbox.is_default).toBe(0);

    const dupRes = await app.fetch(
      new Request("http://localhost/api/v1/mailboxes", {
        method: "POST",
        headers: { ...humanHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ localPart: "SUPPORT" }),
      }),
      typedEnv,
    );
    expect(dupRes.status).toBe(409);

    const filteredRes = await app.fetch(
      new Request(`http://localhost/api/v1/mailboxes?mailboxId=${created.mailbox.id}`, {
        headers: humanHeaders,
      }),
      typedEnv,
    );
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as {
      mailboxes: { id: string; address: string }[];
      unreadCounts: Record<string, number>;
    };
    expect(filtered.mailboxes).toHaveLength(2);
    expect(filtered.unreadCounts.inbox).toBe(0);
  });

  it("GET /threads lists threads ordered by last_message_at DESC and supports filters", async () => {
    const app = createApp();

    const allRes = await app.fetch(
      new Request("http://localhost/api/v1/threads", { headers: humanHeaders }),
      typedEnv,
    );
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      threads: { id: string; labels: { name: string }[] }[];
    };
    expect(allBody.threads.map((t) => t.id)).toEqual(["th-2", "th-1"]);

    const inboxUnreadRes = await app.fetch(
      new Request("http://localhost/api/v1/threads?folder=inbox&unreadOnly=true&label=finance", {
        headers: humanHeaders,
      }),
      typedEnv,
    );
    expect(inboxUnreadRes.status).toBe(200);
    const filtered = (await inboxUnreadRes.json()) as {
      threads: { id: string; labels: { name: string }[] }[];
    };
    expect(filtered.threads).toHaveLength(1);
    expect(filtered.threads[0].id).toBe("th-1");
    expect(filtered.threads[0].labels.map((l) => l.name)).toEqual(["finance"]);

    const pagedRes = await app.fetch(
      new Request("http://localhost/api/v1/threads?limit=1&offset=1", { headers: humanHeaders }),
      typedEnv,
    );
    const paged = (await pagedRes.json()) as { threads: { id: string }[] };
    expect(paged.threads.map((t) => t.id)).toEqual(["th-1"]);
  });

  it("GET /threads/:id returns thread, ordered messages, attachments, and labels", async () => {
    const app = createApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/threads/th-1", { headers: humanHeaders }),
      typedEnv,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      thread: { id: string; subject: string };
      messages: { id: string }[];
      attachments: { id: string; filename: string }[];
      labels: { name: string }[];
    };
    expect(body.thread.id).toBe("th-1");
    expect(body.messages.map((m) => m.id)).toEqual(["msg-1", "msg-2"]);
    expect(body.attachments).toHaveLength(1);
    expect(body.attachments[0].filename).toBe("invoice-42.pdf");
    expect(body.labels.map((l) => l.name)).toEqual(["finance"]);

    const missing = await app.fetch(
      new Request("http://localhost/api/v1/threads/nonexistent", { headers: humanHeaders }),
      typedEnv,
    );
    expect(missing.status).toBe(404);
  });

  it("PATCH /threads/:id updates star, folder, read state, labels, and logs audit for agent", async () => {
    const rawAgentToken = "cmail_tok_label_agent_0123456789abcdef";
    const hash = await sha256Hex(rawAgentToken);
    await typedEnv.DB.prepare(
      `INSERT INTO api_tokens (id, name, token_hash, token_prefix, scopes_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind("tok-label", "Labeler", hash, "cmail_tok_label_", JSON.stringify(["mail:read", "mail:label"]))
      .run();

    const app = createApp();
    const patchRes = await app.fetch(
      new Request("http://localhost/api/v1/threads/th-1", {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${rawAgentToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          folder: "archive",
          isStarred: true,
          isRead: true,
          spamOverride: true,
          addLabels: ["urgent", "q4"],
          removeLabels: ["finance"],
        }),
      }),
      typedEnv,
    );
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as {
      thread: {
        folder: string;
        is_starred: number;
        unread_count: number;
        spam_override: number;
      };
      messages: { is_read: number }[];
      labels: { name: string }[];
    };

    expect(updated.thread.folder).toBe("archive");
    expect(updated.thread.is_starred).toBe(1);
    expect(updated.thread.unread_count).toBe(0);
    expect(updated.thread.spam_override).toBe(1);
    expect(updated.messages.every((m) => m.is_read === 1)).toBe(true);
    expect(updated.labels.map((l) => l.name)).toEqual(["q4", "urgent"]);

    const auditRows = await typedEnv.DB.prepare(
      "SELECT actor_id, actor_type, action, target_id FROM agent_audit_log WHERE target_id = ?",
    )
      .bind("th-1")
      .all<{ actor_id: string; actor_type: string; action: string; target_id: string }>();

    expect(auditRows.results).toHaveLength(1);
    expect(auditRows.results[0]).toEqual({
      actor_id: "tok-label",
      actor_type: "agent_token",
      action: "thread.update",
      target_id: "th-1",
    });

    // Validation error returns 400
    const badRes = await app.fetch(
      new Request("http://localhost/api/v1/threads/th-1", {
        method: "PATCH",
        headers: { ...humanHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ folder: "not-a-folder" }),
      }),
      typedEnv,
    );
    expect(badRes.status).toBe(400);
  });

  it("GET /attachments/:id streams attachment bytes from R2 with proper headers", async () => {
    const app = createApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/attachments/att-1", { headers: humanHeaders }),
      typedEnv,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="invoice-42.pdf"');
    expect(await res.text()).toBe("%PDF-1.4\n42");
  });

  it("GET /search executes FTS5 search with mark snippets and safely handles syntax errors", async () => {
    const app = createApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/search?q=Workers&limit=10", { headers: humanHeaders }),
      typedEnv,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      query: string;
      results: { message_id: string; thread_id: string; match_snippet: string; folder: string }[];
    };
    expect(body.results).toHaveLength(1);
    expect(body.results[0].message_id).toBe("msg-1");
    expect(body.results[0].thread_id).toBe("th-1");
    expect(body.results[0].folder).toBe("inbox");
    expect(body.results[0].match_snippet).toContain("<mark>Workers</mark>");

    // Malformed FTS5 syntax should not 500
    const trickyRes = await app.fetch(
      new Request(
        `http://localhost/api/v1/search?q=${encodeURIComponent('(((OR NOT "unbalanced:***')}`,
        { headers: humanHeaders },
      ),
      typedEnv,
    );
    expect(trickyRes.status).toBe(200);
    const trickyBody = (await trickyRes.json()) as { results: unknown[] };
    expect(Array.isArray(trickyBody.results)).toBe(true);
  });

  it("POST/GET/DELETE /tokens and GET /audit manage tokens and audit logs (admin/human only)", async () => {
    const app = createApp();

    // Create token as human
    const createRes = await app.fetch(
      new Request("http://localhost/api/v1/tokens", {
        method: "POST",
        headers: { ...humanHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Reader Agent",
          scopes: ["mail:read"],
          allowedAddresses: ["founder@example.com"],
        }),
      }),
      typedEnv,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      id: string;
      token: string;
      token_prefix: string;
      scopes: string[];
    };
    expect(created.token).toMatch(/^cmail_tok_[0-9a-f]{32}$/);
    expect(created.scopes).toEqual(["mail:read"]);

    // Newly created token authenticates for read endpoints
    const readWithToken = await app.fetch(
      new Request("http://localhost/api/v1/threads", {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      typedEnv,
    );
    expect(readWithToken.status).toBe(200);

    // Non-admin agent is forbidden from /tokens and /audit
    const forbiddenTokens = await app.fetch(
      new Request("http://localhost/api/v1/tokens", {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      typedEnv,
    );
    expect(forbiddenTokens.status).toBe(403);

    const forbiddenAudit = await app.fetch(
      new Request("http://localhost/api/v1/audit", {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      typedEnv,
    );
    expect(forbiddenAudit.status).toBe(403);

    // GET /tokens lists tokens without token_hash
    const listRes = await app.fetch(
      new Request("http://localhost/api/v1/tokens", { headers: humanHeaders }),
      typedEnv,
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { tokens: Record<string, unknown>[] };
    expect(listBody.tokens).toHaveLength(1);
    expect(listBody.tokens[0].id).toBe(created.id);
    expect("token_hash" in listBody.tokens[0]).toBe(false);
    expect("token" in listBody.tokens[0]).toBe(false);

    // DELETE /tokens/:id revokes the token
    const delRes = await app.fetch(
      new Request(`http://localhost/api/v1/tokens/${created.id}`, {
        method: "DELETE",
        headers: humanHeaders,
      }),
      typedEnv,
    );
    expect(delRes.status).toBe(200);

    // Revoked token is now rejected
    const afterRevoke = await app.fetch(
      new Request("http://localhost/api/v1/threads", {
        headers: { Authorization: `Bearer ${created.token}` },
      }),
      typedEnv,
    );
    expect(afterRevoke.status).toBe(401);

    // GET /audit lists recent audit rows
    const auditRes = await app.fetch(
      new Request("http://localhost/api/v1/audit", { headers: humanHeaders }),
      typedEnv,
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      entries: { action: string; target_id: string }[];
    };
    const actions = auditBody.entries.map((e) => e.action);
    expect(actions).toContain("token.create");
    expect(actions).toContain("token.revoke");
  });

  it("GET /export/mbox streams MBOX from R2 with fallback for missing blobs", async () => {
    const app = createApp();
    const res = await app.fetch(
      new Request("http://localhost/api/v1/export/mbox", { headers: humanHeaders }),
      typedEnv,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/mbox");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="cmail-export.mbox"',
    );

    const mboxText = await res.text();
    // Ordered by received_at ASC: msg-1 (09:00), msg-2 (10:00, fallback), msg-3 (12:00)
    const idx1 = mboxText.indexOf("Raw R2 invoice body.");
    const idx2 = mboxText.indexOf("Reminder: payment is due next Friday.");
    const idx3 = mboxText.indexOf("Design notes body.");
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);

    // Verify MBOX envelope lines and >From escaping
    expect(mboxText).toContain("From billing@cloudflare.com Tue Dec  1 09:00:00 2026\n");
    expect(mboxText).toContain(">From inside body line.");
    expect(mboxText).toContain("From alex@design.io Tue Dec  1 12:00:00 2026\n");
    // Synthesized fallback includes headers
    expect(mboxText).toContain("Subject: Re: Cloudflare Invoice #42");
  });
});
