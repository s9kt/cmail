import { Hono } from "hono";
import type { Folder } from "../../shared/types";
import type { Env } from "../env";
import { requireScope, type AppVariables } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/ratelimit";

export interface SearchResult {
  message_id: string;
  thread_id: string;
  subject: string;
  from_address: string;
  match_snippet: string;
  rank: number;
  mailbox_id: string;
  folder: Folder;
  is_starred: number;
  unread_count: number;
  message_count: number;
  last_message_at: string;
  thread_snippet: string;
}

export function sanitizeFtsQuery(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const tokens = trimmed
    .split(/\s+/)
    .map((token) => token.replace(/^["'`]+|["'`]+$/g, "").trim())
    .filter((token) => /[\p{L}\p{N}]/u.test(token));

  if (tokens.length === 0) return "";

  return tokens
    .map((token) => `"${token.replace(/"/g, '""')}"`)
    .join(" ");
}

export async function searchMessages(
  db: D1Database,
  query: string,
  limit = 25,
): Promise<SearchResult[]> {
  const sanitized = sanitizeFtsQuery(query);
  if (!sanitized) return [];

  const safeLimit = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.trunc(limit) : 25));

  try {
    const res = await db
      .prepare(
        `SELECT
           messages_fts.message_id,
           messages_fts.thread_id,
           messages_fts.subject,
           messages_fts.from_address,
           snippet(messages_fts, 5, '<mark>', '</mark>', '...', 24) AS match_snippet,
           bm25(messages_fts) AS rank,
           t.mailbox_id,
           t.folder,
           t.is_starred,
           t.unread_count,
           t.message_count,
           t.last_message_at,
           t.snippet AS thread_snippet
         FROM messages_fts
         INNER JOIN threads t ON t.id = messages_fts.thread_id
         WHERE messages_fts MATCH ?
         ORDER BY rank ASC, t.last_message_at DESC
         LIMIT ?`,
      )
      .bind(sanitized, safeLimit)
      .all<SearchResult>();

    return res.results;
  } catch {
    return [];
  }
}

export const searchRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

searchRoutes.get("/search", requireScope("mail:read"), rateLimitMiddleware(2), async (c) => {
  const q = c.req.query("q") ?? "";
  const limitRaw = c.req.query("limit");
  const limit = limitRaw ? Number(limitRaw) : 25;

  const results = await searchMessages(c.env.DB, q, limit);
  return c.json({ query: q, results });
});
