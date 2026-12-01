/**
 * RFC 5322 email subject normalization, plus-address parsing, and thread resolution.
 */

const SUBJECT_FALLBACK_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_REFERENCES_LOOKUP = 50;

/**
 * Strips leading Re:/Fwd:/Fw: prefixes (repeatedly, case-insensitive) and
 * leading bracketed mailing-list tags like `[cmail]`, then normalizes
 * whitespace and lowercases the result.
 */
export function normalizeSubject(subject: string): string {
  let current = subject.trim();
  while (current.length > 0) {
    const next = current
      .replace(/^(?:re|fwd|fw)(?:\[\d+\])?:\s*/i, "")
      .replace(/^\[[^\]]+\]\s*/, "")
      .trim();
    if (next === current) {
      break;
    }
    current = next;
  }
  return current.replace(/\s+/g, " ").toLowerCase();
}

/**
 * Parses a recipient email address with optional plus-addressing tag.
 * Example: `pranav+github@example.com` -> `{ baseAddress: "pranav@example.com", tag: "github" }`.
 */
export function parsePlusAddress(recipient: string): {
  baseAddress: string;
  tag: string | null;
} {
  const trimmed = recipient.trim();
  const angleMatch = trimmed.match(/<([^>]+)>/);
  const raw = (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();

  const atIndex = raw.lastIndexOf("@");
  if (atIndex === -1) {
    return { baseAddress: raw, tag: null };
  }

  const localPart = raw.slice(0, atIndex);
  const domain = raw.slice(atIndex + 1);
  const plusIndex = localPart.indexOf("+");

  if (plusIndex === -1) {
    return { baseAddress: `${localPart}@${domain}`, tag: null };
  }

  const baseLocal = localPart.slice(0, plusIndex);
  const rawTag = localPart.slice(plusIndex + 1).trim();
  return {
    baseAddress: `${baseLocal}@${domain}`,
    tag: rawTag.length > 0 ? rawTag : null,
  };
}

/**
 * Parses an RFC 5322 References header string into an array of Message-ID tokens.
 */
export function parseReferencesHeader(references: string | null | undefined): string[] {
  if (!references) {
    return [];
  }
  const bracketed = references.match(/<[^>]+>/g);
  if (bracketed && bracketed.length > 0) {
    return bracketed.map((id) => id.trim()).filter((id) => id.length > 0);
  }
  return references
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/**
 * Resolves an existing thread ID for an incoming message in a mailbox:
 * 1. Match any Message-ID in `references` against `messages.rfc_message_id`.
 * 2. Match `inReplyTo` against `messages.rfc_message_id`.
 * 3. Fall back to matching `threads.normalized_subject` within the last 30 days.
 */
export async function resolveThreadId(
  db: D1Database,
  mailboxId: string,
  opts: {
    references: string[];
    inReplyTo: string | null;
    normalizedSubject: string;
  },
): Promise<string | null> {
  const cleanedRefs = opts.references
    .map((ref) => ref.trim())
    .filter((ref) => ref.length > 0)
    .slice(-MAX_REFERENCES_LOOKUP);

  if (cleanedRefs.length > 0) {
    const placeholders = cleanedRefs.map(() => "?").join(", ");
    const refMatch = await db
      .prepare(
        `SELECT thread_id
         FROM messages
         WHERE mailbox_id = ? AND rfc_message_id IN (${placeholders})
         ORDER BY received_at DESC
         LIMIT 1`,
      )
      .bind(mailboxId, ...cleanedRefs)
      .first<{ thread_id: string }>();

    if (refMatch?.thread_id) {
      return refMatch.thread_id;
    }
  }

  const inReplyTo = opts.inReplyTo?.trim() ?? "";
  if (inReplyTo.length > 0) {
    const replyMatch = await db
      .prepare(
        `SELECT thread_id
         FROM messages
         WHERE mailbox_id = ? AND rfc_message_id = ?
         ORDER BY received_at DESC
         LIMIT 1`,
      )
      .bind(mailboxId, inReplyTo)
      .first<{ thread_id: string }>();

    if (replyMatch?.thread_id) {
      return replyMatch.thread_id;
    }
  }

  const normalizedSubject = opts.normalizedSubject.trim();
  if (normalizedSubject.length > 0) {
    const cutoffIso = new Date(Date.now() - SUBJECT_FALLBACK_WINDOW_MS).toISOString();
    const subjectMatch = await db
      .prepare(
        `SELECT id
         FROM threads
         WHERE mailbox_id = ?
           AND normalized_subject = ?
           AND last_message_at >= ?
         ORDER BY last_message_at DESC
         LIMIT 1`,
      )
      .bind(mailboxId, normalizedSubject, cutoffIso)
      .first<{ id: string }>();

    if (subjectMatch?.id) {
      return subjectMatch.id;
    }
  }

  return null;
}
