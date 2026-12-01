import { createMcpHandler } from "agents/mcp/server";
import type { AuthContext } from "../../shared/types";
import type { Env } from "../env";
import { createCmailMcpServer } from "./tools";

export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  auth: AuthContext,
): Promise<Response> {
  // Ensure Host header is populated for in-process / test Requests that omit it,
  // while preserving any caller-supplied Host header for DNS rebinding checks.
  let normalizedRequest = request;
  if (!request.headers.has("host")) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set("host", url.host);
    normalizedRequest = new Request(request, { headers });
  }

  const handler = createMcpHandler(() => createCmailMcpServer(env, auth), {
    route: "/mcp",
  });

  return handler(normalizedRequest, env, ctx);
}
