import type { MiddlewareHandler } from "hono";
import type { Env } from "../env";
import type { AppVariables } from "./auth";

export async function checkRateLimit(
  env: Env,
  key: string,
  delta = 1,
): Promise<boolean> {
  if (!env.AGENT_RATE_LIMITER) return true;
  try {
    const opts = delta > 1 ? { key, delta } : { key };
    const { success } = await env.AGENT_RATE_LIMITER.limit(opts);
    return success;
  } catch (err) {
    // Older local workerd binaries (pre-Nov 2026) reject `delta`; fall back to unit limit.
    if (err instanceof Error && err.message.includes("delta")) {
      const { success } = await env.AGENT_RATE_LIMITER.limit({ key });
      return success;
    }
    throw err;
  }
}

export function rateLimitMiddleware(
  delta = 1,
): MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth || auth.kind === "human") {
      await next();
      return;
    }
    const allowed = await checkRateLimit(c.env, `agent:${auth.actorId}`, delta);
    if (!allowed) {
      return c.json({ error: "Rate limit exceeded" }, 429);
    }
    await next();
  };
}
