import { Hono } from "hono";
import { z } from "zod";
import { BRAND } from "../../shared/brand";
import {
  ALL_SCOPES,
  type ApiTokenRecord,
  type AuditLogRecord,
  type Scope,
} from "../../shared/types";
import type { Env } from "../env";
import { logAudit } from "../lib/audit";
import { requireScope, sha256Hex, type AppVariables } from "../middleware/auth";

const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(ALL_SCOPES)).min(1),
  allowedAddresses: z.array(z.string().trim().min(1)).nullable().optional(),
});

interface ApiTokenRow {
  id: string;
  name: string;
  token_prefix: string;
  scopes_json: string;
  allowed_addresses_json: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

function generateRawToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${BRAND.tokenPrefix}${hex}`;
}

function mapTokenRow(row: ApiTokenRow): ApiTokenRecord {
  return {
    id: row.id,
    name: row.name,
    token_prefix: row.token_prefix,
    scopes: JSON.parse(row.scopes_json) as Scope[],
    allowed_addresses: row.allowed_addresses_json
      ? (JSON.parse(row.allowed_addresses_json) as string[])
      : null,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
    created_at: row.created_at,
  };
}

export const tokenRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

tokenRoutes.get("/tokens", requireScope("mail:admin"), async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, name, token_prefix, scopes_json, allowed_addresses_json,
            last_used_at, revoked_at, created_at
     FROM api_tokens
     ORDER BY created_at DESC`,
  ).all<ApiTokenRow>();

  return c.json({ tokens: rows.results.map(mapTokenRow) });
});

tokenRoutes.post("/tokens", requireScope("mail:admin"), async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = createTokenSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", issues: parsed.error.issues }, 400);
  }

  const id = crypto.randomUUID();
  const rawToken = generateRawToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, BRAND.tokenPrefix.length + 6);
  const scopesJson = JSON.stringify(parsed.data.scopes);
  const allowedAddresses = parsed.data.allowedAddresses ?? null;
  const allowedAddressesJson = allowedAddresses ? JSON.stringify(allowedAddresses) : null;

  await c.env.DB.prepare(
    `INSERT INTO api_tokens (id, name, token_hash, token_prefix, scopes_json, allowed_addresses_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, parsed.data.name, tokenHash, tokenPrefix, scopesJson, allowedAddressesJson)
    .run();

  const created = await c.env.DB.prepare(
    `SELECT id, name, token_prefix, scopes_json, allowed_addresses_json,
            last_used_at, revoked_at, created_at
     FROM api_tokens WHERE id = ?`,
  )
    .bind(id)
    .first<ApiTokenRow>();

  await logAudit(c.env.DB, c.get("auth"), "token.create", id, {
    name: parsed.data.name,
    scopes: parsed.data.scopes,
  });

  return c.json(
    {
      ...(created
        ? mapTokenRow(created)
        : {
            id,
            name: parsed.data.name,
            token_prefix: tokenPrefix,
            scopes: parsed.data.scopes,
            allowed_addresses: allowedAddresses,
            last_used_at: null,
            revoked_at: null,
            created_at: new Date().toISOString(),
          }),
      token: rawToken,
    },
    201,
  );
});

tokenRoutes.delete("/tokens/:id", requireScope("mail:admin"), async (c) => {
  const id = c.req.param("id");
  const existing = await c.env.DB.prepare("SELECT id FROM api_tokens WHERE id = ?")
    .bind(id)
    .first<{ id: string }>();

  if (!existing) {
    return c.json({ error: "Token not found" }, 404);
  }

  await c.env.DB.prepare("UPDATE api_tokens SET revoked_at = datetime('now') WHERE id = ?")
    .bind(id)
    .run();

  await logAudit(c.env.DB, c.get("auth"), "token.revoke", id, {});

  return c.json({ ok: true, id });
});

tokenRoutes.get("/audit", requireScope("mail:admin"), async (c) => {
  const limitRaw = c.req.query("limit");
  const offsetRaw = c.req.query("offset");
  const limit = Math.max(1, Math.min(200, limitRaw ? Math.trunc(Number(limitRaw)) || 50 : 50));
  const offset = Math.max(0, offsetRaw ? Math.trunc(Number(offsetRaw)) || 0 : 0);

  const rows = await c.env.DB.prepare(
    `SELECT id, actor_id, actor_type, action, target_id, metadata_json, created_at
     FROM agent_audit_log
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`,
  )
    .bind(limit, offset)
    .all<AuditLogRecord>();

  return c.json({ entries: rows.results, limit, offset });
});
