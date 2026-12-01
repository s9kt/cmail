import type { Env, EmailMessageBuilderInput } from "../env";
import type {
  AuthContext,
  MailboxRecord,
  MessageRecord,
  RealtimeEvent,
  ThreadRecord,
} from "../../shared/types";
import { hasScope, isAddressAllowed } from "../middleware/auth";
import { logAudit } from "../lib/audit";

export const MAX_AGENT_RECIPIENTS = 10;

export class OutboundError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "OutboundError";
    this.status = status;
  }
}

export interface SendEmailRequest {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
}

export interface DispatchEmailResult {
  messageId: string;
  threadId: string;
  rfcMessageId: string;
}

export interface CreateDraftRequest {
  from: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  textBody?: string;
  htmlBody?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
}

export interface CreateDraftResult {
  messageId: string;
  threadId: string;
  direction: "draft";
}

export interface SubmitSendOrApprovalRequest {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  rationale?: string;
}

export type SubmitSendOrApprovalResult =
  | ({ status: "sent" } & DispatchEmailResult)
  | { status: "pending_approval"; approvalId: string };

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function normalizeSubject(subject: string): string {
  let normalized = subject.trim();
  const prefixRegex = /^(?:re|fwd|fw)\s*:\s*/i;
  while (prefixRegex.test(normalized)) {
    normalized = normalized.replace(prefixRegex, "").trim();
  }
  return normalized.replace(/\s+/g, " ").toLowerCase();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function textToHtml(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const paragraphs = trimmed.split(/\r?\n\s*\r?\n/);
  const body = paragraphs
    .map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, "<br />")}</p>`)
    .join("\n");
  return `<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;line-height:1.5;color:#111827;">${body}</body></html>`;
}

function makeSnippet(textBody: string, htmlBody: string): string {
  const source =
    textBody.trim() ||
    htmlBody
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return source.replace(/\s+/g, " ").trim().slice(0, 160);
}

function buildRawEml(params: {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  textBody: string;
  htmlBody: string;
  rfcMessageId: string;
  inReplyTo: string | null;
  references: string[];
  dateIso: string;
}): string {
  const headers: string[] = [
    `From: ${sanitizeHeaderValue(params.from)}`,
    `To: ${params.to.map(sanitizeHeaderValue).join(", ")}`,
  ];
  if (params.cc.length > 0) {
    headers.push(`Cc: ${params.cc.map(sanitizeHeaderValue).join(", ")}`);
  }
  headers.push(`Subject: ${sanitizeHeaderValue(params.subject)}`);
  headers.push(`Date: ${new Date(params.dateIso).toUTCString()}`);
  headers.push(`Message-ID: ${sanitizeHeaderValue(params.rfcMessageId)}`);
  if (params.inReplyTo) {
    headers.push(`In-Reply-To: ${sanitizeHeaderValue(params.inReplyTo)}`);
  }
  if (params.references.length > 0) {
    headers.push(
      `References: ${params.references.map(sanitizeHeaderValue).join(" ")}`,
    );
  }
  headers.push("MIME-Version: 1.0");

  const hasHtml = params.htmlBody.trim().length > 0;
  if (hasHtml) {
    const boundary = `----=_Part_${crypto.randomUUID().replace(/-/g, "")}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    return [
      headers.join("\r\n"),
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      params.textBody,
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      params.htmlBody,
      `--${boundary}--`,
      "",
    ].join("\r\n");
  }

  headers.push("Content-Type: text/plain; charset=utf-8");
  headers.push("Content-Transfer-Encoding: 8bit");
  return `${headers.join("\r\n")}\r\n\r\n${params.textBody}\r\n`;
}

export async function broadcastBestEffort(
  env: Env,
  mailboxId: string,
  event: RealtimeEvent,
): Promise<void> {
  try {
    if (!env.MAILBOX_DO) {
      return;
    }
    const stub = env.MAILBOX_DO.getByName(mailboxId);
    await stub.broadcast(event);
  } catch (err) {
    console.warn("MailboxDO broadcast failed:", err);
  }
}

export async function resolveMailboxIdForAddress(
  env: Env,
  address: string,
): Promise<string> {
  const normalized = address.trim().toLowerCase();
  const byAddress = await env.DB.prepare(
    "SELECT id FROM mailboxes WHERE lower(address) = ? LIMIT 1",
  )
    .bind(normalized)
    .first<{ id: string }>();
  if (byAddress) {
    return byAddress.id;
  }

  const defaultMailbox = await env.DB.prepare(
    "SELECT id FROM mailboxes WHERE is_default = 1 LIMIT 1",
  ).first<{ id: string }>();
  if (defaultMailbox) {
    return defaultMailbox.id;
  }

  return "default";
}

async function resolveOrCreateMailbox(
  env: Env,
  address: string,
): Promise<Pick<MailboxRecord, "id" | "address" | "display_name">> {
  const normalized = address.trim().toLowerCase();
  const existing = await env.DB.prepare(
    "SELECT id, address, display_name FROM mailboxes WHERE lower(address) = ? LIMIT 1",
  )
    .bind(normalized)
    .first<Pick<MailboxRecord, "id" | "address" | "display_name">>();

  if (existing) {
    return existing;
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO mailboxes (id, address, display_name, is_default) VALUES (?, ?, '', 0)",
  )
    .bind(id, normalized)
    .run();

  return { id, address: normalized, display_name: "" };
}

async function resolveThreadingHeaders(
  env: Env,
  threadId: string | null | undefined,
  explicitInReplyTo: string | null | undefined,
  explicitReferences: string[] | undefined,
): Promise<{ inReplyTo: string | null; references: string[] }> {
  let inReplyTo = explicitInReplyTo?.trim() || null;
  let references = (explicitReferences ?? [])
    .map((r) => r.trim())
    .filter((r) => r.length > 0);

  if (threadId && !inReplyTo && references.length === 0) {
    const latest = await env.DB.prepare(
      `SELECT rfc_message_id, references_json
       FROM messages
       WHERE thread_id = ? AND rfc_message_id IS NOT NULL
       ORDER BY received_at DESC
       LIMIT 1`,
    )
      .bind(threadId)
      .first<Pick<MessageRecord, "rfc_message_id" | "references_json">>();

    if (latest?.rfc_message_id) {
      inReplyTo = latest.rfc_message_id;
      try {
        const parsed = JSON.parse(latest.references_json) as unknown;
        if (Array.isArray(parsed)) {
          references = parsed.filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          );
        }
      } catch {
        references = [];
      }
      if (!references.includes(latest.rfc_message_id)) {
        references.push(latest.rfc_message_id);
      }
    }
  }

  return { inReplyTo, references };
}

export async function dispatchEmail(
  env: Env,
  params: SendEmailRequest,
): Promise<DispatchEmailResult> {
  const fromAddress = params.from.trim().toLowerCase();
  const to = params.to.map((a) => a.trim()).filter((a) => a.length > 0);
  const cc = (params.cc ?? []).map((a) => a.trim()).filter((a) => a.length > 0);
  const subject = params.subject.trim() || "(no subject)";
  const textBody = params.textBody;
  const htmlBody = params.htmlBody ?? "";

  if (!fromAddress) {
    throw new OutboundError(400, "From address is required");
  }
  if (to.length === 0) {
    throw new OutboundError(400, "At least one recipient in 'to' is required");
  }

  const { inReplyTo, references } = await resolveThreadingHeaders(
    env,
    params.threadId,
    params.inReplyTo,
    params.references,
  );

  // Allowlist ONLY threading headers; never pass platform-controlled headers
  // (Date, Message-ID, From, To, Subject).
  const headers: Record<string, string> = {};
  if (inReplyTo) {
    headers["In-Reply-To"] = sanitizeHeaderValue(inReplyTo);
  }
  if (references.length > 0) {
    headers["References"] = references.map(sanitizeHeaderValue).join(" ");
  }

  const mailbox = await resolveOrCreateMailbox(env, fromAddress);
  const effectiveHtmlBody = htmlBody.length > 0 ? htmlBody : textToHtml(textBody);

  const emailPayload: EmailMessageBuilderInput = {
    from: mailbox.display_name
      ? { email: fromAddress, name: mailbox.display_name }
      : fromAddress,
    to,
    ...(cc.length > 0 ? { cc } : {}),
    subject,
    text: textBody,
    ...(effectiveHtmlBody.length > 0 ? { html: effectiveHtmlBody } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };

  const sendResult = await env.EMAIL.send(emailPayload);
  const rfcMessageId = sendResult.messageId;

  const messageId = crypto.randomUUID();
  const now = new Date().toISOString();
  const rawKey = `blobs/${messageId}/raw.eml`;

  const emlContent = buildRawEml({
    from: mailbox.display_name
      ? `${mailbox.display_name} <${fromAddress}>`
      : fromAddress,
    to,
    cc,
    subject,
    textBody,
    htmlBody: effectiveHtmlBody,
    rfcMessageId,
    inReplyTo,
    references,
    dateIso: now,
  });
  const rawBytes = new TextEncoder().encode(emlContent);

  if (env.MAIL_BUCKET) {
    await env.MAIL_BUCKET.put(rawKey, rawBytes, {
      httpMetadata: { contentType: "message/rfc822" },
    });
  }

  const snippet = makeSnippet(textBody, effectiveHtmlBody);

  let resolvedThreadId: string | null = null;
  if (params.threadId) {
    const existingThread = await env.DB.prepare(
      "SELECT id FROM threads WHERE id = ? LIMIT 1",
    )
      .bind(params.threadId)
      .first<Pick<ThreadRecord, "id">>();

    if (existingThread) {
      resolvedThreadId = existingThread.id;
      await env.DB.prepare(
        `UPDATE threads
         SET last_message_at = ?, snippet = ?, message_count = message_count + 1
         WHERE id = ?`,
      )
        .bind(now, snippet, resolvedThreadId)
        .run();
    }
  }

  if (!resolvedThreadId) {
    resolvedThreadId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO threads
         (id, mailbox_id, subject, normalized_subject, snippet, last_message_at, message_count, unread_count, folder)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'sent')`,
    )
      .bind(
        resolvedThreadId,
        mailbox.id,
        subject,
        normalizeSubject(subject),
        snippet,
        now,
      )
      .run();
  }

  await env.DB.prepare(
    `INSERT INTO messages
       (id, thread_id, mailbox_id, rfc_message_id, in_reply_to, references_json,
        direction, delivery_status, from_address, from_name, to_json, cc_json,
        subject, text_body, html_body, r2_raw_key, size_bytes, is_read, received_at)
     VALUES (?, ?, ?, ?, ?, ?, 'outbound', 'sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  )
    .bind(
      messageId,
      resolvedThreadId,
      mailbox.id,
      rfcMessageId,
      inReplyTo,
      JSON.stringify(references),
      fromAddress,
      mailbox.display_name,
      JSON.stringify(to),
      JSON.stringify(cc),
      subject,
      textBody,
      htmlBody,
      rawKey,
      rawBytes.byteLength,
      now,
    )
    .run();

  const allRecipients = [...to, ...cc].join(", ");
  await env.DB.prepare(
    `INSERT INTO messages_fts
       (message_id, thread_id, subject, from_address, to_addresses, text_body)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      messageId,
      resolvedThreadId,
      subject,
      fromAddress,
      allRecipients,
      textBody,
    )
    .run();

  await broadcastBestEffort(env, mailbox.id, {
    type: "new_message",
    threadId: resolvedThreadId,
    messageId,
    mailboxId: mailbox.id,
  });

  return {
    messageId,
    threadId: resolvedThreadId,
    rfcMessageId,
  };
}

export async function createDraft(
  env: Env,
  auth: AuthContext,
  params: CreateDraftRequest,
): Promise<CreateDraftResult> {
  const fromAddress = params.from.trim().toLowerCase();
  if (!fromAddress) {
    throw new OutboundError(400, "From address is required");
  }
  if (!isAddressAllowed(auth, fromAddress)) {
    throw new OutboundError(
      403,
      `From address '${fromAddress}' is not allowed for this token`,
    );
  }

  const to = (params.to ?? []).map((a) => a.trim()).filter((a) => a.length > 0);
  const cc = (params.cc ?? []).map((a) => a.trim()).filter((a) => a.length > 0);
  const subject = params.subject?.trim() ?? "";
  const textBody = params.textBody ?? "";
  const htmlBody = params.htmlBody ?? "";
  const inReplyTo = params.inReplyTo?.trim() || null;
  const references = (params.references ?? [])
    .map((r) => r.trim())
    .filter((r) => r.length > 0);

  const mailbox = await resolveOrCreateMailbox(env, fromAddress);
  const now = new Date().toISOString();
  const snippet = makeSnippet(textBody, htmlBody);

  let resolvedThreadId: string | null = null;
  if (params.threadId) {
    const existingThread = await env.DB.prepare(
      "SELECT id FROM threads WHERE id = ? LIMIT 1",
    )
      .bind(params.threadId)
      .first<Pick<ThreadRecord, "id">>();

    if (existingThread) {
      resolvedThreadId = existingThread.id;
      await env.DB.prepare(
        `UPDATE threads
         SET last_message_at = ?, snippet = ?, message_count = message_count + 1
         WHERE id = ?`,
      )
        .bind(now, snippet, resolvedThreadId)
        .run();
    }
  }

  if (!resolvedThreadId) {
    resolvedThreadId = crypto.randomUUID();
    const threadSubject = subject || "(no subject)";
    await env.DB.prepare(
      `INSERT INTO threads
         (id, mailbox_id, subject, normalized_subject, snippet, last_message_at, message_count, unread_count, folder)
       VALUES (?, ?, ?, ?, ?, ?, 1, 0, 'sent')`,
    )
      .bind(
        resolvedThreadId,
        mailbox.id,
        threadSubject,
        normalizeSubject(threadSubject),
        snippet,
        now,
      )
      .run();
  }

  const messageId = crypto.randomUUID();
  const sizeBytes = new TextEncoder().encode(textBody + htmlBody).byteLength;

  await env.DB.prepare(
    `INSERT INTO messages
       (id, thread_id, mailbox_id, rfc_message_id, in_reply_to, references_json,
        direction, delivery_status, from_address, from_name, to_json, cc_json,
        subject, text_body, html_body, r2_raw_key, size_bytes, is_read, received_at)
     VALUES (?, ?, ?, NULL, ?, ?, 'draft', NULL, ?, ?, ?, ?, ?, ?, ?, '', ?, 1, ?)`,
  )
    .bind(
      messageId,
      resolvedThreadId,
      mailbox.id,
      inReplyTo,
      JSON.stringify(references),
      fromAddress,
      mailbox.display_name,
      JSON.stringify(to),
      JSON.stringify(cc),
      subject,
      textBody,
      htmlBody,
      sizeBytes,
      now,
    )
    .run();

  await logAudit(env.DB, auth, "mail.draft.create", messageId, {
    threadId: resolvedThreadId,
    from: fromAddress,
    to,
    cc,
  });

  return {
    messageId,
    threadId: resolvedThreadId,
    direction: "draft",
  };
}

export async function submitSendOrApproval(
  env: Env,
  auth: AuthContext,
  params: SubmitSendOrApprovalRequest,
): Promise<SubmitSendOrApprovalResult> {
  const fromAddress = params.from.trim().toLowerCase();
  if (!fromAddress) {
    throw new OutboundError(400, "From address is required");
  }

  if (!isAddressAllowed(auth, fromAddress)) {
    throw new OutboundError(
      403,
      `From address '${fromAddress}' is not allowed for this token`,
    );
  }

  const to = params.to.map((a) => a.trim()).filter((a) => a.length > 0);
  const cc = (params.cc ?? []).map((a) => a.trim()).filter((a) => a.length > 0);

  if (to.length === 0) {
    throw new OutboundError(400, "At least one recipient in 'to' is required");
  }

  const totalRecipients = to.length + cc.length;
  if (auth.kind !== "human" && totalRecipients > MAX_AGENT_RECIPIENTS) {
    throw new OutboundError(
      400,
      `Agents may send to at most ${MAX_AGENT_RECIPIENTS} total recipients`,
    );
  }

  if (auth.kind === "human" || hasScope(auth, "mail:send:direct")) {
    const dispatched = await dispatchEmail(env, {
      from: fromAddress,
      to,
      cc,
      subject: params.subject,
      textBody: params.textBody,
      htmlBody: params.htmlBody,
      threadId: params.threadId,
      inReplyTo: params.inReplyTo,
      references: params.references,
    });

    await logAudit(env.DB, auth, "mail.send", dispatched.messageId, {
      threadId: dispatched.threadId,
      from: fromAddress,
      to,
      cc,
      rfcMessageId: dispatched.rfcMessageId,
    });

    return {
      status: "sent",
      ...dispatched,
    };
  }

  if (hasScope(auth, "mail:send:approval")) {
    let validThreadId: string | null = null;
    if (params.threadId) {
      const existingThread = await env.DB.prepare(
        "SELECT id FROM threads WHERE id = ? LIMIT 1",
      )
        .bind(params.threadId)
        .first<{ id: string }>();
      if (existingThread) {
        validThreadId = existingThread.id;
      }
    }

    const approvalId = crypto.randomUUID();
    const subject = params.subject.trim() || "(no subject)";
    const htmlBody = params.htmlBody ?? "";
    const rationale = params.rationale ?? "";

    await env.DB.prepare(
      `INSERT INTO approval_queue
         (id, actor_id, actor_name, thread_id, from_address, to_json, cc_json,
          subject, text_body, html_body, rationale, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
    )
      .bind(
        approvalId,
        auth.actorId,
        auth.actorName,
        validThreadId,
        fromAddress,
        JSON.stringify(to),
        JSON.stringify(cc),
        subject,
        params.textBody,
        htmlBody,
        rationale,
      )
      .run();

    await logAudit(env.DB, auth, "mail.approval.requested", approvalId, {
      from: fromAddress,
      to,
      cc,
      subject,
      threadId: validThreadId,
    });

    const mailboxId = await resolveMailboxIdForAddress(env, fromAddress);
    await broadcastBestEffort(env, mailboxId, {
      type: "approval_requested",
      approvalId,
      actorName: auth.actorName,
      subject,
    });

    return {
      status: "pending_approval",
      approvalId,
    };
  }

  throw new OutboundError(403, "Insufficient scope to send email");
}
