import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { Hono } from "hono";
import {
  authMiddleware,
  clearJwksCache,
  requireScope,
  sha256Hex,
  type AppVariables,
} from "../src/worker/middleware/auth";
import { rateLimitMiddleware } from "../src/worker/middleware/ratelimit";
import type { Env } from "../src/worker/env";

const typedEnv = env as unknown as Env;

function createTestApp() {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();
  app.use("/protected/*", authMiddleware);
  app.get("/protected/read", requireScope("mail:read"), rateLimitMiddleware(1), (c) => {
    return c.json({ auth: c.get("auth") });
  });
  app.post("/protected/direct", requireScope("mail:send:direct"), rateLimitMiddleware(10), (c) => {
    return c.json({ ok: true });
  });
  return app;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("auth & rate-limit middleware", () => {
  beforeEach(() => {
    clearJwksCache();
    vi.restoreAllMocks();
  });

  it("rejects requests with missing credentials (401)", async () => {
    const app = createTestApp();
    const res = await app.fetch(new Request("http://localhost/protected/read"), typedEnv);
    expect(res.status).toBe(401);
  });

  it("authenticates human via DEV_AUTH_BYPASS + X-Dev-User", async () => {
    const app = createTestApp();
    const res = await app.fetch(
      new Request("http://localhost/protected/read", {
        headers: { "X-Dev-User": "me@example.com" },
      }),
      typedEnv,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { auth: { kind: string; email: string } };
    expect(body.auth.kind).toBe("human");
    expect(body.auth.email).toBe("me@example.com");
  });

  it("authenticates agent via valid Bearer token and enforces scopes", async () => {
    const rawToken = "cmail_tok_test_valid_123456";
    const hash = await sha256Hex(rawToken);
    await typedEnv.DB.prepare(
      `INSERT INTO api_tokens (id, name, token_hash, token_prefix, scopes_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind("tok-1", "Read Agent", hash, "cmail_tok_te", JSON.stringify(["mail:read"]))
      .run();

    const app = createTestApp();
    const okRes = await app.fetch(
      new Request("http://localhost/protected/read", {
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      typedEnv,
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { auth: { kind: string; actorId: string } };
    expect(okBody.auth.kind).toBe("agent_token");
    expect(okBody.auth.actorId).toBe("tok-1");

    const forbiddenRes = await app.fetch(
      new Request("http://localhost/protected/direct", {
        method: "POST",
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      typedEnv,
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it("rejects revoked agent tokens (401)", async () => {
    const rawToken = "cmail_tok_revoked_999";
    const hash = await sha256Hex(rawToken);
    await typedEnv.DB.prepare(
      `INSERT INTO api_tokens (id, name, token_hash, token_prefix, scopes_json, revoked_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    )
      .bind("tok-rev", "Revoked", hash, "cmail_tok_re", JSON.stringify(["mail:read"]))
      .run();

    const app = createTestApp();
    const res = await app.fetch(
      new Request("http://localhost/protected/read", {
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      typedEnv,
    );
    expect(res.status).toBe(401);
  });

  it("verifies Cloudflare Access RS256 JWT via Cf-Access-Jwt-Assertion header", async () => {
    const keyPair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & {
      kid?: string;
    };
    publicJwk.kid = "kid-test-1";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ keys: [publicJwk] }), {
        headers: { "Content-Type": "application/json" },
      }),
    );

    const header = toBase64Url(
      new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: "kid-test-1" })),
    );
    const payload = toBase64Url(
      new TextEncoder().encode(
        JSON.stringify({
          aud: ["test-aud-123"],
          email: "founder@example.com",
          sub: "sub-founder",
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      ),
    );
    const sigBuf = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keyPair.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    const jwt = `${header}.${payload}.${toBase64Url(new Uint8Array(sigBuf))}`;

    const app = createTestApp();
    const res = await app.fetch(
      new Request("http://localhost/protected/read", {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      }),
      {
        ...typedEnv,
        DEV_AUTH_BYPASS: "false",
        CF_ACCESS_TEAM_DOMAIN: "myteam.cloudflareaccess.com",
        CF_ACCESS_AUD: "test-aud-123",
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { auth: { kind: string; email: string } };
    expect(body.auth.kind).toBe("human");
    expect(body.auth.email).toBe("founder@example.com");
  });

  it("enforces weighted rate limit via AGENT_RATE_LIMITER binding (429)", async () => {
    const rawToken = "cmail_tok_ratelimit_123";
    const hash = await sha256Hex(rawToken);
    await typedEnv.DB.prepare(
      `INSERT INTO api_tokens (id, name, token_hash, token_prefix, scopes_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind("tok-rl", "RL Agent", hash, "cmail_tok_ra", JSON.stringify(["mail:read", "mail:send:direct"]))
      .run();

    const limitMock = vi.fn().mockResolvedValueOnce({ success: false });
    const app = createTestApp();
    const res = await app.fetch(
      new Request("http://localhost/protected/direct", {
        method: "POST",
        headers: { Authorization: `Bearer ${rawToken}` },
      }),
      {
        ...typedEnv,
        AGENT_RATE_LIMITER: { limit: limitMock },
      },
    );
    expect(res.status).toBe(429);
    expect(limitMock).toHaveBeenCalledWith({ key: "agent:tok-rl", delta: 10 });
  });
});
