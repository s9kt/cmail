import PostalMime, { type Address, type Attachment } from "postal-mime";
import type { Env } from "../env";
import { processQueueJob } from "../queue/consumer";
import {
  normalizeSubject,
  parsePlusAddress,
  parseReferencesHeader,
  resolveThreadId,
} from "./threading";

export interface InboundEmailResult {
  messageId: string;
  threadId: string;
  mailboxId: string;
}

interface NormalizedAddress {
  address: string;
  name: string;
}

interface StoredAttachment {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  r2Key: string;
}

function flattenAddresses(addresses: Address[] | undefined): NormalizedAddress[] {
  if (!addresses || addresses.length === 0) {
    return [];
  }
  const result: NormalizedAddress[] = [];
  for (const entry of addresses) {
    if ("group" in entry && Array.isArray(entry.group)) {
      for (const member of entry.group) {
        if (member.address) {
          result.push({
            address: member.address.trim().toLowerCase(),
            name: member.name?.trim() ?? "",
          });
        }
      }
    } else if (entry.address) {
      result.push({
        address: entry.address.trim().toLowerCase(),
        name: entry.name?.trim() ?? "",
      });
    }
  }
  return result;
}

function sanitizeFilename(filename: string | null | undefined): string {
  const base = (filename ?? "")
    .replace(/[/\\]/g, "_")
    .replace(/\.\.+/g, ".")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
  return base.length > 0 ? base : "attachment";
}

function attachmentToBytes(content: Attachment["content"]): Uint8Array {
  if (content instanceof Uint8Array) {
    return content;
  }
  if (content instanceof ArrayBuffer) {
    return new Uint8Array(content);
  }
  return new TextEncoder().encode(content);
}

function buildSnippet(textBody: string, htmlBody: string): string {
  const source =
    textBody.trim().length > 0
      ? textBody
      : htmlBody.replace(/<[^>]+>/g, " ");
  return source.replace(/\s+/g, " ").trim().slice(0, 200);
}

async function resolveMailbox(
  db: D1Database,
  baseAddress: string,
  primaryDomain: string,
): Promise<string> {
  const exact = await db
    .prepare("SELECT id FROM mailboxes WHERE lower(address) = ? LIMIT 1")
    .bind(baseAddress)
    .first<{ id: string }>();

  if (exact?.id) {
    return exact.id;
  }

  const fallback = await db
    .prepare("SELECT id FROM mailboxes WHERE is_default = 1 LIMIT 1")
    .first<{ id: string }>();

  if (fallback?.id) {
    return fallback.id;
  }

  const normalizedDomain = primaryDomain.trim().toLowerCase();
  const atIndex = baseAddress.lastIndexOf("@");
  const recipientDomain = atIndex !== -1 ? baseAddress.slice(atIndex + 1) : "";

  if (normalizedDomain.length > 0 && recipientDomain === normalizedDomain) {
    const newId = crypto.randomUUID();
    const displayName = atIndex !== -1 ? baseAddress.slice(0, atIndex) : baseAddress;
    await db
      .prepare(
        `INSERT INTO mailboxes (id, address, display_name, is_default)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(address) DO NOTHING`,
      )
      .bind(newId, baseAddress, displayName)
      .run();

    const created = await db
      .prepare("SELECT id FROM mailboxes WHERE lower(address) = ? LIMIT 1")
      .bind(baseAddress)
      .first<{ id: string }>();

    if (created?.id) {
      return created.id;
    }
  }

  throw new Error(`No mailbox found for recipient: ${baseAddress}`);
}

export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  env: Env,
  ctx?: ExecutionContext,
): Promise<InboundEmailResult> {
  const messageId = crypto.randomUUID();
  const r2RawKey = `blobs/${messageId}/raw.eml`;

  // Durability first: read raw bytes and archive to R2 before MIME parsing (if R2 bound).
  const rawBuffer = await new Response(message.raw).arrayBuffer();
  const rawBytes = new Uint8Array(rawBuffer);
  if (env.MAIL_BUCKET) {
    await env.MAIL_BUCKET.put(r2RawKey, rawBytes, {
      httpMetadata: { contentType: "message/rfc822" },
    });
  }

  // Parse MIME payload.
  const parsed = await PostalMime.parse(rawBytes);

  // Resolve target mailbox from recipient address (with plus-addressing).
  const { baseAddress, tag } = parsePlusAddress(message.to);
  const mailboxId = await resolveMailbox(env.DB, baseAddress, env.PRIMARY_DOMAIN);

  // Upload attachments to R2 (if R2 bound).
  const storedAttachments: StoredAttachment[] = [];
  const attachments = parsed.attachments ?? [];
  for (let idx = 0; idx < attachments.length; idx++) {
    const att = attachments[idx];
    const safeFilename = sanitizeFilename(att.filename);
    const r2Key = `blobs/${messageId}/attachments/${idx}-${safeFilename}`;
    const bytes = attachmentToBytes(att.content);
    const contentType = att.mimeType || "application/octet-stream";

    if (env.MAIL_BUCKET) {
      await env.MAIL_BUCKET.put(r2Key, bytes, {
        httpMetadata: { contentType },
      });
    }

    storedAttachments.push({
      id: crypto.randomUUID(),
      filename: att.filename?.trim() || safeFilename,
      contentType,
      sizeBytes: bytes.byteLength,
      r2Key,
    });
  }

  // Extract headers & body fields.
  const rfcMessageId =
    parsed.messageId?.trim() || message.headers.get("message-id")?.trim() || null;
  const inReplyTo =
    parsed.inReplyTo?.trim() || message.headers.get("in-reply-to")?.trim() || null;
  const references = parseReferencesHeader(
    parsed.references ?? message.headers.get("references"),
  );

  const subject = parsed.subject?.trim() || "(no subject)";
  const normalizedSubject = normalizeSubject(parsed.subject ?? "");

  const fromAddress =
    parsed.from && "address" in parsed.from && parsed.from.address
      ? parsed.from.address.trim().toLowerCase()
      : message.from.trim().toLowerCase();
  const fromName = parsed.from?.name?.trim() ?? "";

  const toList = flattenAddresses(parsed.to);
  if (toList.length === 0) {
    toList.push({ address: message.to.trim().toLowerCase(), name: "" });
  }
  const ccList = flattenAddresses(parsed.cc);

  const textBody = parsed.text ?? "";
  const htmlBody = parsed.html ?? "";
  const snippet = buildSnippet(textBody, htmlBody);
  const receivedAt = new Date().toISOString();

  // Resolve existing thread or create a new one.
  const existingThreadId = await resolveThreadId(env.DB, mailboxId, {
    references,
    inReplyTo,
    normalizedSubject,
  });
  const threadId = existingThreadId ?? crypto.randomUUID();

  const statements: D1PreparedStatement[] = [];

  if (existingThreadId) {
    statements.push(
      env.DB.prepare(
        `UPDATE threads
         SET message_count = message_count + 1,
             unread_count = unread_count + 1,
             snippet = ?,
             last_message_at = ?,
             folder = CASE WHEN folder IN ('sent', 'archive') THEN 'inbox' ELSE folder END
         WHERE id = ?`,
      ).bind(snippet, receivedAt, threadId),
    );
  } else {
    statements.push(
      env.DB.prepare(
        `INSERT INTO threads (
           id, mailbox_id, subject, normalized_subject, snippet,
           last_message_at, message_count, unread_count, folder
         ) VALUES (?, ?, ?, ?, ?, ?, 1, 1, 'inbox')`,
      ).bind(threadId, mailboxId, subject, normalizedSubject, snippet, receivedAt),
    );
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO messages (
         id, thread_id, mailbox_id, rfc_message_id, in_reply_to, references_json,
         direction, delivery_status, from_address, from_name, to_json, cc_json,
         subject, text_body, html_body, r2_raw_key, size_bytes, is_read, received_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'inbound', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    ).bind(
      messageId,
      threadId,
      mailboxId,
      rfcMessageId,
      inReplyTo,
      JSON.stringify(references),
      fromAddress,
      fromName,
      JSON.stringify(toList),
      JSON.stringify(ccList),
      subject,
      textBody,
      htmlBody,
      r2RawKey,
      rawBytes.byteLength,
      receivedAt,
    ),
  );

  statements.push(
    env.DB.prepare(
      `INSERT INTO messages_fts (
         message_id, thread_id, subject, from_address, to_addresses, text_body
       ) VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      messageId,
      threadId,
      subject,
      fromAddress,
      toList.map((entry) => entry.address).join(" "),
      textBody,
    ),
  );

  for (const att of storedAttachments) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO attachments (
           id, message_id, filename, content_type, size_bytes, r2_key
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(
        att.id,
        messageId,
        att.filename,
        att.contentType,
        att.sizeBytes,
        att.r2Key,
      ),
    );
  }

  await env.DB.batch(statements);

  // Upsert plus-address label and link to thread.
  if (tag) {
    const newLabelId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO labels (id, mailbox_id, name)
       VALUES (?, ?, ?)
       ON CONFLICT(mailbox_id, name) DO NOTHING`,
    )
      .bind(newLabelId, mailboxId, tag)
      .run();

    const labelRow = await env.DB.prepare(
      "SELECT id FROM labels WHERE mailbox_id = ? AND name = ? LIMIT 1",
    )
      .bind(mailboxId, tag)
      .first<{ id: string }>();

    if (labelRow?.id) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO thread_labels (thread_id, label_id)
         VALUES (?, ?)`,
      )
        .bind(threadId, labelRow.id)
        .run();
    }
  }

  // Enqueue enrichment job if queue binding is present, else run inline via waitUntil.
  const enrichJob = {
    type: "enrich_message" as const,
    messageId,
    threadId,
    mailboxId,
  };
  if (env.JOBS_QUEUE) {
    await env.JOBS_QUEUE.send(enrichJob);
  } else if (ctx) {
    ctx.waitUntil(
      processQueueJob(enrichJob, env).catch((err) => {
        console.warn("Inline AI enrichment failed:", err);
      }),
    );
  }

  // Best-effort realtime notification via MailboxDO.
  if (env.MAILBOX_DO) {
    try {
      await env.MAILBOX_DO.getByName(mailboxId).broadcast({
        type: "new_message",
        threadId,
        messageId,
        mailboxId,
      });
    } catch {
      // Best-effort notification; ignore DO failures during inbound ingestion.
    }
  }

  return { messageId, threadId, mailboxId };
}
