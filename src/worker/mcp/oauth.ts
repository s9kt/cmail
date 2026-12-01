import {
  OAuthProvider,
  type OAuthHelpers,
  type OAuthResourceAuth,
} from "@cloudflare/workers-oauth-provider";
import { BRAND } from "../../shared/brand";
import { ALL_SCOPES, type AuthContext, type Scope } from "../../shared/types";
import type { Env } from "../env";
import { authenticateRequest, verifyBearerToken } from "../middleware/auth";
import { handleMcpRequest } from "./server";

export interface OAuthTokenProps {
  actorId: string;
  actorName: string;
  email: string;
  scopes: Scope[];
  allowedAddresses: string[] | null;
}

type EnvWithOAuth = Env & { OAUTH_PROVIDER?: OAuthHelpers };

type OAuthExecutionContext = ExecutionContext & {
  props?: Partial<OAuthTokenProps>;
  auth?: OAuthResourceAuth;
};

const CONSENT_SCOPES: readonly { scope: Scope; label: string; description: string }[] = [
  {
    scope: "mail:read",
    label: "Read mail",
    description: "List threads, read messages, search mail, and view approval status.",
  },
  {
    scope: "mail:label",
    label: "Organize & label",
    description: "Add/remove labels, archive, star, and mark threads read/unread.",
  },
  {
    scope: "mail:draft",
    label: "Create drafts",
    description: "Save draft messages without sending them.",
  },
  {
    scope: "mail:send:approval",
    label: "Send with approval",
    description: "Queue outbound emails and replies for your explicit human approval.",
  },
  {
    scope: "mail:send:direct",
    label: "Send directly",
    description: "Send outbound emails and replies immediately without approval.",
  },
];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeBaseUrl(publicUrl: string | undefined, requestUrl: string): string {
  const raw = (publicUrl?.trim() || new URL(requestUrl).origin).replace(/\/+$/, "");
  const parsed = new URL(raw);
  return parsed.origin;
}

function toValidScopes(rawScopes: readonly string[] | undefined): Scope[] {
  const validSet = new Set<string>(ALL_SCOPES);
  const filtered = (rawScopes ?? []).filter((s): s is Scope => validSet.has(s));
  return filtered.length > 0 ? Array.from(new Set(filtered)) : ["mail:read"];
}

function renderConsentHtml(params: {
  clientName: string;
  redirectUri: string;
  userEmail: string;
  handle: string;
  requestedScopes: string[];
}): string {
  const requestedSet = new Set(
    params.requestedScopes.length > 0
      ? params.requestedScopes
      : ["mail:read", "mail:send:approval"],
  );

  const scopeItems = CONSENT_SCOPES.map(({ scope, label, description }) => {
    const checked = requestedSet.has(scope) ? " checked" : "";
    return `
      <label class="scope-row">
        <input type="checkbox" name="scope" value="${escapeHtml(scope)}"${checked} />
        <span>
          <strong>${escapeHtml(label)}</strong> <code>${escapeHtml(scope)}</code>
          <small>${escapeHtml(description)}</small>
        </span>
      </label>`;
  }).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize ${escapeHtml(params.clientName)} — ${escapeHtml(BRAND.name)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0d0d0d; color: #f5f5f5; margin: 0; padding: 2rem; display: flex; justify-content: center; }
    .card { width: 100%; max-width: 520px; background: #171717; border: 1px solid #2a2a2a; border-radius: 12px; padding: 1.75rem; box-shadow: 0 12px 36px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    .meta { color: #a3a3a3; font-size: 0.9rem; margin-bottom: 1.25rem; }
    .scope-row { display: flex; gap: 0.75rem; align-items: flex-start; padding: 0.65rem 0.75rem; border: 1px solid #262626; border-radius: 8px; margin-bottom: 0.5rem; cursor: pointer; }
    .scope-row:hover { border-color: rgba(243, 128, 32, 0.55); }
    .scope-row input { accent-color: #f38020; }
    .scope-row small { display: block; color: #a3a3a3; margin-top: 0.2rem; }
    code { font-size: 0.8rem; color: #faae40; }
    .actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
    button { flex: 1; padding: 0.7rem 1rem; border-radius: 8px; border: 0; font-weight: 600; cursor: pointer; }
    .approve { background: #f38020; color: #fff; }
    .approve:hover { background: #ff8e31; }
    .deny { background: #262626; color: #f5f5f5; }
    .deny:hover { background: #333333; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Authorize ${escapeHtml(params.clientName)}</h1>
    <p class="meta">
      Signed in as <strong>${escapeHtml(params.userEmail)}</strong>.<br />
      Redirecting to <code>${escapeHtml(params.redirectUri)}</code>
    </p>
    <form method="POST" action="/authorize">
      <input type="hidden" name="handle" value="${escapeHtml(params.handle)}" />
      <fieldset style="border:0;padding:0;margin:0;">
        <legend style="font-weight:600;margin-bottom:0.5rem;">Select permissions to grant:</legend>
        ${scopeItems}
      </fieldset>
      <div class="actions">
        <button type="submit" name="action" value="deny" class="deny">Deny</button>
        <button type="submit" name="action" value="approve" class="approve">Approve</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}

async function handleAuthorize(
  request: Request,
  env: EnvWithOAuth,
): Promise<Response> {
  const auth = await authenticateRequest(request, env);
  if (!auth || auth.kind !== "human") {
    return new Response("Human authentication via Cloudflare Access is required.", {
      status: 401,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  const oauthHelpers = env.OAUTH_PROVIDER;
  if (!oauthHelpers) {
    return new Response("OAuth provider helpers unavailable.", { status: 500 });
  }

  if (request.method === "GET") {
    const oauthReqInfo = await oauthHelpers.parseAuthRequest(request);
    const consentDesc = await oauthHelpers.describeConsent(oauthReqInfo);
    const consentTx = await oauthHelpers.beginConsent(oauthReqInfo);

    const html = renderConsentHtml({
      clientName: consentDesc.clientName || oauthReqInfo.clientId,
      redirectUri: oauthReqInfo.redirectUri,
      userEmail: auth.email,
      handle: consentTx.handle,
      requestedScopes: oauthReqInfo.scope,
    });

    const headers = new Headers(consentTx.headers);
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(html, { status: 200, headers });
  }

  if (request.method === "POST") {
    const formData = await request.formData();
    const handle = String(formData.get("handle") ?? "").trim();
    const action = String(formData.get("action") ?? "approve").trim();

    if (!handle) {
      return new Response("Missing consent handle.", { status: 400 });
    }

    if (action === "deny") {
      const denied = await oauthHelpers.denyConsent(request, handle, {
        description: "The user denied the authorization request.",
      });
      return new Response(null, { status: 302, headers: denied.headers });
    }

    const selectedScopes = toValidScopes(
      formData.getAll("scope").map((v) => String(v)),
    );

    const approved = await oauthHelpers.approveConsent(request, handle, {
      scope: selectedScopes,
    });

    const client = await oauthHelpers.lookupClient(approved.request.clientId);
    const actorName = client?.clientName || approved.request.clientId;
    const props: OAuthTokenProps = {
      actorId: `oauth:${approved.request.clientId}`,
      actorName,
      email: auth.email,
      scopes: selectedScopes,
      allowedAddresses: null,
    };

    const { redirectTo } = await oauthHelpers.completeAuthorization({
      request: approved.request,
      userId: encodeURIComponent(auth.actorId),
      metadata: {
        email: auth.email,
        clientName: actorName,
      },
      scope: selectedScopes,
      props,
    });

    const headers = new Headers(approved.headers);
    headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers });
  }

  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, POST" },
  });
}

export type FetchHandler = (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) => Response | Promise<Response>;

function buildOAuthProvider(
  baseUrl: string,
  fallbackFetch: FetchHandler | ExportedHandlerFetchHandler<Env>,
): OAuthProvider<Env> {
  return new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        const oauthCtx = ctx as OAuthExecutionContext;
        const props = oauthCtx.props;
        const grantedScopes = toValidScopes(
          oauthCtx.auth?.scope ?? props?.scopes,
        );
        const auth: AuthContext = {
          kind: "agent_oauth",
          actorId:
            props?.actorId ||
            (oauthCtx.auth?.clientId ? `oauth:${oauthCtx.auth.clientId}` : "oauth-agent"),
          actorName: props?.actorName || oauthCtx.auth?.clientId || "OAuth MCP Client",
          scopes: grantedScopes,
          allowedAddresses: props?.allowedAddresses ?? null,
        };
        return handleMcpRequest(request, env, ctx, auth);
      },
    },
    defaultHandler: {
      async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        const url = new URL(request.url);
        if (url.pathname === "/authorize") {
          return handleAuthorize(request, env as EnvWithOAuth);
        }
        return (fallbackFetch as FetchHandler)(request, env, ctx);
      },
    },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [...ALL_SCOPES],
    requiredScopes: ["mail:read"],
    resourceMetadata: {
      resource: `${baseUrl}/mcp`,
      resource_name: `${BRAND.name} MCP Server`,
      bearer_methods_supported: ["header"],
    },
  });
}

export function createOAuthApp(
  fallbackFetch: FetchHandler | ExportedHandlerFetchHandler<Env>,
): FetchHandler {
  const providerCache = new Map<string, OAuthProvider<Env>>();

  function getProvider(baseUrl: string): OAuthProvider<Env> {
    let provider = providerCache.get(baseUrl);
    if (!provider) {
      provider = buildOAuthProvider(baseUrl, fallbackFetch);
      providerCache.set(baseUrl, provider);
    }
    return provider;
  }

  return async function handleOAuthOrMcpRequest(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const baseUrl = normalizeBaseUrl(env.PUBLIC_URL, request.url);
    const provider = getProvider(baseUrl);

    // Serve RFC 9728 Protected Resource Metadata at both the root well-known path
    // (/.well-known/oauth-protected-resource) and the resource-suffixed path (/mcp).
    if (url.pathname === "/.well-known/oauth-protected-resource") {
      const aliasedUrl = new URL("/.well-known/oauth-protected-resource/mcp", url.origin);
      aliasedUrl.search = url.search;
      return provider.fetch(new Request(aliasedUrl, request), env, ctx);
    }

    // Static Bearer token (Authorization: Bearer cmail_tok_...) fast-path on /mcp
    // so headless/CLI agents work seamlessly alongside OAuth 2.1 clients.
    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      const authHeader = request.headers.get("Authorization");
      if (authHeader?.startsWith("Bearer ")) {
        const rawToken = authHeader.slice(7).trim();
        if (rawToken.startsWith(BRAND.tokenPrefix)) {
          const auth = await verifyBearerToken(env.DB, rawToken);
          if (!auth) {
            return new Response(
              JSON.stringify({
                error: "invalid_token",
                error_description: "Invalid or revoked API token",
              }),
              {
                status: 401,
                headers: {
                  "Content-Type": "application/json",
                  "Cache-Control": "no-store",
                  "WWW-Authenticate": `Bearer realm="OAuth", error="invalid_token", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
                },
              },
            );
          }
          return handleMcpRequest(request, env, ctx, auth);
        }
      }
    }

    return provider.fetch(request, env, ctx);
  };
}
