import { Hono } from "hono";
import { z } from "zod";
import type {
  AttachmentRecord,
  AuthContext,
  Folder,
  LabelRecord,
  MailboxRecord,
  MessageRecord,
  ThreadRecord,
} from "../../shared/types";
import type { Env } from "../env";
import { logAudit } from "../lib/audit";
import { requireScope, type AppVariables } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/ratelimit";

export const FOLDERS = ["inbox", "sent", "archive", "trash", "spam"] as const;

export interface ThreadWithLabels extends ThreadRecord {
  labels: LabelRecord[];
}

export interface ListThreadsOptions {
  folder?: string;
  label?: string;
  unreadOnly?: boolean;
  mailboxId?: string;
  limit?: number;
  offset?: number;
}

export interface ThreadDetail {
  thread: ThreadRecord;
  messages: MessageRecord[];
  attachments: AttachmentRecord[];
  labels: LabelRecord[];
}

export const updateThreadSchema = z.object({
  folder: z.enum(FOLDERS).optional(),
  isStarred: z.boolean().optional(),
  isRead: z.boolean().optional(),
  spamOverride: z.boolean().optional(),
  addLabels: z.array(z.string().trim().min(1).max(64)).optional(),
  removeLabels: z.array(z.string().trim().min(1).max(64)).optional(),
});

export type ThreadPatch = z.infer<typeof updateThreadSchema>;

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

export async function listThreads(
  db: D1Database,
  opts: ListThreadsOptions = {},
): Promise<ThreadWithLabels[]> {
  const limit = clampInt(opts.limit, 50, 1, 200);
  const offset = clampInt(opts.offset, 0, 0, 100_000);

  const joins: string[] = [];
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (opts.label) {
    joins.push(
      "INNER JOIN thread_labels tl ON tl.thread_id = t.id",
      "INNER JOIN labels l ON l.id = tl.label_id",
    );
    conditions.push("(l.name = ? OR l.id = ?)");
    params.push(opts.label, opts.label);
  }

  if (opts.folder) {
    conditions.push("t.folder = ?");
    params.push(opts.folder);
  }

  if (opts.mailboxId) {
    conditions.push("t.mailbox_id = ?");
    params.push(opts.mailboxId);
  }

  if (opts.unreadOnly) {
    conditions.push("t.unread_count > 0");
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sql = `
    SELECT DISTINCT t.*
    FROM threads t
    ${joins.join("\n")}
    ${whereClause}
    ORDER BY t.last_message_at DESC
    LIMIT ? OFFSET ?
  `;
  params.push(limit, offset);

  const rows = await db
    .prepare(sql)
    .bind(...params)
    .all<ThreadRecord>();

  const threads = rows.results;
  if (threads.length === 0) return [];

  const placeholders = threads.map(() => "?").join(", ");
  const labelRows = await db
    .prepare(
      `SELECT tl.thread_id, l.id, l.mailbox_id, l.name, l.color
       FROM thread_labels tl
       INNER JOIN labels l ON l.id = tl.label_id
       WHERE tl.thread_id IN (${placeholders})
       ORDER BY l.name ASC`,
    )
    .bind(...threads.map((t) => t.id))
    .all<LabelRecord & { thread_id: string }>();

  const labelsByThread = new Map<string, LabelRecord[]>();
  for (const row of labelRows.results) {
    const list = labelsByThread.get(row.thread_id) ?? [];
    list.push({
      id: row.id,
      mailbox_id: row.mailbox_id,
      name: row.name,
      color: row.color,
    });
    labelsByThread.set(row.thread_id, list);
  }

  return threads.map((t) => ({
    ...t,
    labels: labelsByThread.get(t.id) ?? [],
  }));
}

export async function getThreadDetail(
  db: D1Database,
  threadId: string,
): Promise<ThreadDetail | null> {
  const thread = await db
    .prepare("SELECT * FROM threads WHERE id = ?")
    .bind(threadId)
    .first<ThreadRecord>();

  if (!thread) return null;

  const [messagesRes, attachmentsRes, labelsRes] = await Promise.all([
    db
      .prepare("SELECT * FROM messages WHERE thread_id = ? ORDER BY received_at ASC")
      .bind(threadId)
      .all<MessageRecord>(),
    db
      .prepare(
        `SELECT a.*
         FROM attachments a
         INNER JOIN messages m ON m.id = a.message_id
         WHERE m.thread_id = ?
         ORDER BY a.id ASC`,
      )
      .bind(threadId)
      .all<AttachmentRecord>(),
    db
      .prepare(
        `SELECT l.*
         FROM labels l
         INNER JOIN thread_labels tl ON tl.label_id = l.id
         WHERE tl.thread_id = ?
         ORDER BY l.name ASC`,
      )
      .bind(threadId)
      .all<LabelRecord>(),
  ]);

  return {
    thread,
    messages: messagesRes.results,
    attachments: attachmentsRes.results,
    labels: labelsRes.results,
  };
}

export async function updateThread(
  db: D1Database,
  threadId: string,
  patch: ThreadPatch,
  auth?: AuthContext,
): Promise<ThreadDetail | null> {
  const existing = await db
    .prepare("SELECT * FROM threads WHERE id = ?")
    .bind(threadId)
    .first<ThreadRecord>();

  if (!existing) return null;

  const setClauses: string[] = [];
  const bindValues: unknown[] = [];

  if (patch.folder !== undefined) {
    setClauses.push("folder = ?");
    bindValues.push(patch.folder);
  }

  if (patch.isStarred !== undefined) {
    setClauses.push("is_starred = ?");
    bindValues.push(patch.isStarred ? 1 : 0);
  }

  if (patch.spamOverride !== undefined) {
    setClauses.push("spam_override = ?");
    bindValues.push(patch.spamOverride ? 1 : 0);
  }

  if (patch.isRead !== undefined) {
    const readFlag = patch.isRead ? 1 : 0;
    await db
      .prepare("UPDATE messages SET is_read = ? WHERE thread_id = ?")
      .bind(readFlag, threadId)
      .run();

    let unreadCount = 0;
    if (!patch.isRead) {
      const countRow = await db
        .prepare("SELECT COUNT(*) AS cnt FROM messages WHERE thread_id = ? AND is_read = 0")
        .bind(threadId)
        .first<{ cnt: number }>();
      unreadCount = Math.max(1, countRow?.cnt ?? 0);
    }
    setClauses.push("unread_count = ?");
    bindValues.push(unreadCount);
  }

  if (setClauses.length > 0) {
    await db
      .prepare(`UPDATE threads SET ${setClauses.join(", ")} WHERE id = ?`)
      .bind(...bindValues, threadId)
      .run();
  }

  if (patch.addLabels && patch.addLabels.length > 0) {
    for (const labelName of patch.addLabels) {
      await db
        .prepare("INSERT OR IGNORE INTO labels (id, mailbox_id, name) VALUES (?, ?, ?)")
        .bind(crypto.randomUUID(), existing.mailbox_id, labelName)
        .run();

      const label = await db
        .prepare("SELECT id FROM labels WHERE mailbox_id = ? AND name = ?")
        .bind(existing.mailbox_id, labelName)
        .first<{ id: string }>();

      if (label) {
        await db
          .prepare("INSERT OR IGNORE INTO thread_labels (thread_id, label_id) VALUES (?, ?)")
          .bind(threadId, label.id)
          .run();
      }
    }
  }

  if (patch.removeLabels && patch.removeLabels.length > 0) {
    for (const labelKey of patch.removeLabels) {
      await db
        .prepare(
          `DELETE FROM thread_labels
           WHERE thread_id = ?
             AND label_id IN (
               SELECT id FROM labels WHERE mailbox_id = ? AND (name = ? OR id = ?)
             )`,
        )
        .bind(threadId, existing.mailbox_id, labelKey, labelKey)
        .run();
    }
  }

  if (auth && auth.kind !== "human") {
    await logAudit(db, auth, "thread.update", threadId, patch as Record<string, unknown>);
  }

  return getThreadDetail(db, threadId);
}

export const createMailboxSchema = z.object({
  localPart: z
    .string()
    .trim()
    .min(1, "Address is required")
    .max(64, "Address is too long")
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "Use only letters, numbers, dots, hyphens, or underscores",
    ),
  displayName: z.string().trim().max(120).optional().default(""),
});

export const threadRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

threadRoutes.get("/mailboxes", requireScope("mail:read"), rateLimitMiddleware(1), async (c) => {
  const mailboxId = c.req.query("mailboxId") || undefined;

  const unreadQuery = mailboxId
    ? c.env.DB.prepare(
        "SELECT folder, COALESCE(SUM(unread_count), 0) AS unread FROM threads WHERE mailbox_id = ? GROUP BY folder",
      ).bind(mailboxId)
    : c.env.DB.prepare(
        "SELECT folder, COALESCE(SUM(unread_count), 0) AS unread FROM threads GROUP BY folder",
      );

  const [mailboxesRes, approvalsRow, unreadRes] = await Promise.all([
    c.env.DB.prepare(
      "SELECT * FROM mailboxes ORDER BY is_default DESC, created_at ASC",
    ).all<MailboxRecord>(),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM approval_queue WHERE status = 'pending'",
    ).first<{ count: number }>(),
    unreadQuery.all<{ folder: Folder; unread: number }>(),
  ]);

  const unreadCounts: Record<string, number> = {
    inbox: 0,
    sent: 0,
    archive: 0,
    trash: 0,
    spam: 0,
  };
  for (const row of unreadRes.results) {
    unreadCounts[row.folder] = Number(row.unread ?? 0);
  }

  return c.json({
    mailboxes: mailboxesRes.results,
    pendingApprovals: Number(approvalsRow?.count ?? 0),
    unreadCounts,
  });
});

threadRoutes.post("/mailboxes", requireScope("mail:admin"), rateLimitMiddleware(2), async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = createMailboxSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message ?? "Validation failed" },
      400,
    );
  }

  const address = `${parsed.data.localPart.toLowerCase()}@${c.env.PRIMARY_DOMAIN.toLowerCase()}`;
  const existing = await c.env.DB.prepare(
    "SELECT id FROM mailboxes WHERE lower(address) = ? LIMIT 1",
  )
    .bind(address)
    .first<{ id: string }>();

  if (existing) {
    return c.json({ error: "A mailbox with that address already exists." }, 409);
  }

  const countRow = await c.env.DB.prepare(
    "SELECT COUNT(*) AS count FROM mailboxes",
  ).first<{ count: number }>();
  const isDefault = Number(countRow?.count ?? 0) === 0 ? 1 : 0;

  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    "INSERT INTO mailboxes (id, address, display_name, is_default) VALUES (?, ?, ?, ?)",
  )
    .bind(id, address, parsed.data.displayName, isDefault)
    .run();

  const mailbox = await c.env.DB.prepare("SELECT * FROM mailboxes WHERE id = ?")
    .bind(id)
    .first<MailboxRecord>();

  await logAudit(c.env.DB, c.get("auth"), "mailbox.create", id, {
    address,
    displayName: parsed.data.displayName,
  });

  return c.json({ mailbox: mailbox! }, 201);
});

threadRoutes.get("/threads", requireScope("mail:read"), rateLimitMiddleware(1), async (c) => {
  const folder = c.req.query("folder") || undefined;
  const label = c.req.query("label") || undefined;
  const mailboxId = c.req.query("mailboxId") || undefined;
  const unreadOnlyRaw = c.req.query("unreadOnly");
  const unreadOnly = unreadOnlyRaw === "true" || unreadOnlyRaw === "1";

  const limitRaw = c.req.query("limit");
  const offsetRaw = c.req.query("offset");
  const limit = clampInt(limitRaw ? Number(limitRaw) : undefined, 50, 1, 200);
  const offset = clampInt(offsetRaw ? Number(offsetRaw) : undefined, 0, 0, 100_000);

  const threads = await listThreads(c.env.DB, {
    folder,
    label,
    mailboxId,
    unreadOnly,
    limit,
    offset,
  });

  return c.json({ threads, limit, offset });
});

threadRoutes.get("/threads/:id", requireScope("mail:read"), rateLimitMiddleware(1), async (c) => {
  const detail = await getThreadDetail(c.env.DB, c.req.param("id"));
  if (!detail) {
    return c.json({ error: "Thread not found" }, 404);
  }
  return c.json(detail);
});

threadRoutes.patch("/threads/:id", requireScope("mail:label"), rateLimitMiddleware(2), async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = updateThreadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", issues: parsed.error.issues }, 400);
  }

  const updated = await updateThread(
    c.env.DB,
    c.req.param("id"),
    parsed.data,
    c.get("auth"),
  );
  if (!updated) {
    return c.json({ error: "Thread not found" }, 404);
  }

  return c.json(updated);
});

threadRoutes.get(
  "/attachments/:id",
  requireScope("mail:read"),
  rateLimitMiddleware(1),
  async (c) => {
    const attachment = await c.env.DB.prepare("SELECT * FROM attachments WHERE id = ?")
      .bind(c.req.param("id"))
      .first<AttachmentRecord>();

    if (!attachment) {
      return c.json({ error: "Attachment not found" }, 404);
    }

    if (!c.env.MAIL_BUCKET) {
      return c.json({ error: "R2 attachment storage is not enabled on this deployment" }, 501);
    }

    const obj = await c.env.MAIL_BUCKET.get(attachment.r2_key);
    if (!obj) {
      return c.json({ error: "Attachment blob not found" }, 404);
    }

    const safeFilename = attachment.filename.replace(/["\r\n\\]/g, "_");
    const headers = new Headers();
    headers.set("Content-Type", attachment.content_type || "application/octet-stream");
    headers.set("Content-Disposition", `attachment; filename="${safeFilename}"`);
    if (typeof obj.size === "number") {
      headers.set("Content-Length", String(obj.size));
    }

    return new Response(obj.body, { status: 200, headers });
  },
);
