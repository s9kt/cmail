import type { MiddlewareHandler } from "hono";
import type { AuthContext, Scope } from "../../shared/types";
import { BRAND } from "../../shared/brand";
import type { Env } from "../env";

export interface AppVariables {
  auth: AuthContext;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> {
  const normalized = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface JwkKey extends JsonWebKey {
  kid?: string;
}

interface JwksResponse {
  keys: JwkKey[];
}

const jwksCache = new Map<string, { keys: JwkKey[]; expiresAt: number }>();

export function clearJwksCache(): void {
  jwksCache.clear();
}

async function fetchJwks(teamDomain: string): Promise<JwkKey[]> {
  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const url = cleanDomain.endsWith("/cdn-cgi/access/certs")
    ? `https://${cleanDomain}`
    : `https://${cleanDomain}/cdn-cgi/access/certs`;

  const cached = jwksCache.get(url);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudflare Access JWKS: ${res.status}`);
  }
  const data = (await res.json()) as JwksResponse;
  jwksCache.set(url, { keys: data.keys, expiresAt: Date.now() + 5 * 60 * 1000 });
  return data.keys;
}

export async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  expectedAud: string,
): Promise<{ email: string; sub: string } | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; email?: string; sub?: string; exp?: number };
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
  } catch {
    return null;
  }

  if (header.alg !== "RS256") return null;
  if (payload.exp && payload.exp * 1000 < Date.now()) return null;

  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (expectedAud && !audList.includes(expectedAud)) return null;

  const keys = await fetchJwks(teamDomain);
  const matchingKey = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!matchingKey) return null;

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    matchingKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlDecode(sigB64);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, signingInput);
  if (!valid) return null;

  const email = payload.email || payload.sub;
  if (!email) return null;
  return { email, sub: payload.sub || email };
}

export async function verifyBearerToken(
  db: D1Database,
  rawToken: string,
): Promise<AuthContext | null> {
  if (!rawToken.startsWith(BRAND.tokenPrefix)) return null;
  const hash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT id, name, scopes_json, allowed_addresses_json, revoked_at
       FROM api_tokens WHERE token_hash = ?`,
    )
    .bind(hash)
    .first<{
      id: string;
      name: string;
      scopes_json: string;
      allowed_addresses_json: string | null;
      revoked_at: string | null;
    }>();

  if (!row || row.revoked_at) return null;

  await db
    .prepare("UPDATE api_tokens SET last_used_at = datetime('now') WHERE id = ?")
    .bind(row.id)
    .run();

  const scopes = JSON.parse(row.scopes_json) as Scope[];
  const allowedAddresses = row.allowed_addresses_json
    ? (JSON.parse(row.allowed_addresses_json) as string[])
    : null;

  return {
    kind: "agent_token",
    actorId: row.id,
    actorName: row.name,
    scopes,
    allowedAddresses,
  };
}

export async function authenticateRequest(
  request: Request,
  env: Env,
): Promise<AuthContext | null> {
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const agent = await verifyBearerToken(env.DB, token);
    if (agent) return agent;
    return null;
  }

  const accessJwt = request.headers.get("Cf-Access-Jwt-Assertion");
  if (accessJwt && env.CF_ACCESS_TEAM_DOMAIN) {
    try {
      const verified = await verifyAccessJwt(
        accessJwt,
        env.CF_ACCESS_TEAM_DOMAIN,
        env.CF_ACCESS_AUD ?? "",
      );
      if (verified) {
        return {
          kind: "human",
          actorId: verified.sub,
          actorName: verified.email,
          email: verified.email,
          scopes: ["*"],
          allowedAddresses: null,
        };
      }
    } catch {
      return null;
    }
  }

  if (env.DEV_AUTH_BYPASS === "true") {
    const devUser = request.headers.get("X-Dev-User");
    if (devUser) {
      return {
        kind: "human",
        actorId: devUser,
        actorName: devUser,
        email: devUser,
        scopes: ["*"],
        allowedAddresses: null,
      };
    }
  }

  return null;
}

export function hasScope(auth: AuthContext, required: Scope): boolean {
  if (auth.kind === "human") return true;
  if (auth.scopes.includes("mail:admin")) return true;
  return auth.scopes.includes(required);
}

export function isAddressAllowed(auth: AuthContext, address: string): boolean {
  if (auth.kind === "human" || !auth.allowedAddresses) return true;
  const normalized = address.trim().toLowerCase();
  return auth.allowedAddresses.some((a) => a.trim().toLowerCase() === normalized);
}

export const authMiddleware: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  const auth = await authenticateRequest(c.req.raw, c.env);
  if (!auth) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  c.set("auth", auth);
  await next();
};

export function requireScope(
  ...anyOf: Scope[]
): MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const allowed = anyOf.some((scope) => hasScope(auth, scope));
    if (!allowed) {
      return c.json(
        { error: `Insufficient scope: requires one of [${anyOf.join(", ")}]` },
        403,
      );
    }
    await next();
  };
}
