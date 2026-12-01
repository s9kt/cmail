# cmail

> Email that works with agents, not against them.

A self-hosted, agent-native email client and MCP server built 100% on the Cloudflare Workers platform. Humans get a fast SPA inbox protected by Cloudflare Access; AI agents get scoped OAuth 2.1 or Bearer-token MCP access with a human-in-the-loop approval queue and full audit log.

## Architecture (Cloudflare-Native Stack)

| Layer | Primitive | Role in `cmail` |
| --- | --- | --- |
| Compute & SPA | Workers + Static Assets (`@cloudflare/vite-plugin`, Hono) | Single Worker serves the React 19 SPA, `/api/v1/*`, `/mcp`, OAuth 2.1, and WebSockets |
| Database & Search | Cloudflare D1 + SQLite FTS5 (`cmail-db`) | Mailboxes, threads, messages, labels, approvals, tokens, audit log, and full-text search |
| Raw Storage | Cloudflare R2 (`cmail-blobs`) | Raw RFC 5322 `.eml` archives and attachments (zero egress, MBOX-exportable) |
| Inbound Email | Cloudflare Email Routing (`*@<domain>`) + `postal-mime` | Receives mail directly in the Worker `email()` handler and threads it into D1 + R2 |
| Outbound Email | Cloudflare Email Sending (`send_email` binding) | Structured outbound email sending with delivery/bounce/complaint tracking |
| Async Jobs | Cloudflare Queues (`cmail-jobs`) | Async Workers AI enrichment (summary, action items, spam score) and delivery events |
| Realtime Push | Durable Objects (`MailboxDO`, SQLite-backed) | Hibernatable WebSocket fan-out for live inbox, approval, and delivery updates |
| AI & Observability | Workers AI + optional AI Gateway | Runs `@cf/meta/llama-3.1-8b-instruct` for triage with optional gateway caching/logs |
| Human Auth | Cloudflare Access (RS256 JWKS) | Zero-trust login for the web UI and `/authorize` OAuth consent screen |
| Agent Auth & MCP | `@cloudflare/workers-oauth-provider` + KV (`OAUTH_KV`) + `@modelcontextprotocol/server` | Stateless MCP server with OAuth 2.1 (RFC 9728) and scoped static Bearer tokens (`cmail_tok_`) |
| Protection | Workers Rate Limiting (`AGENT_RATE_LIMITER`) | Native per-actor rate limiting on agent API and MCP calls |

## Local Development

```bash
pnpm install
cp .dev.vars.example .dev.vars
pnpm run dev
```

- `DEV_AUTH_BYPASS=true` in `.dev.vars` bypasses Cloudflare Access locally so you can open `http://localhost:5173` directly.
- Run tests and typechecking with:
  ```bash
  pnpm run typecheck
  pnpm run test
  ```

## Zero-Dashboard Production Setup

Provision D1, R2, KV, Queues, Email Routing, Email Sending, Cloudflare Access (app + MCP/OAuth bypass rules), optional AI Gateway, and remote D1 migrations from the terminal — no dashboard clicking required:

```bash
# 1. Authenticate with Cloudflare (or export CLOUDFLARE_API_TOKEN)
pnpm exec cf auth login

# 2. Preview all commands without changing anything (optional)
pnpm run setup -- --dry-run --domain example.com --email me@example.com --ai-gateway cmail-ai

# 3. Provision resources & patch wrangler.jsonc
pnpm run setup -- --domain example.com --email me@example.com --ai-gateway cmail-ai

# 4. Build and deploy
pnpm run deploy
```

`pnpm run setup` also supports interactive prompts when flags are omitted, plus `--hostname <mail.domain>` and `--yes`.

## Connecting AI Agents (MCP)

`cmail` exposes a Streamable HTTP MCP endpoint at `https://mail.<domain>/mcp`.

### Claude / Cursor (OAuth 2.1)

Point your MCP client at the server URL — RFC 9728 metadata discovery and dynamic client registration handle OAuth 2.1 automatically, with Cloudflare Access protecting the `/authorize` consent screen:

```json
{
  "mcpServers": {
    "cmail": {
      "url": "https://mail.example.com/mcp"
    }
  }
}
```

### Hermes / CLI Agents (Scoped Bearer Token)

1. In the `cmail` web UI (Settings → Agent Tokens), create a scoped token (e.g. `mail:read`, `mail:label`, `mail:send:approval`). Tokens are prefixed with `cmail_tok_`.
2. Pass the token in the `Authorization` header:

```json
{
  "mcpServers": {
    "cmail": {
      "url": "https://mail.example.com/mcp",
      "headers": {
        "Authorization": "Bearer cmail_tok_your_token_here"
      }
    }
  }
}
```

Available scopes: `mail:read`, `mail:label`, `mail:draft`, `mail:send:approval`, `mail:send:direct`, `mail:admin`.

## Data Export (MBOX)

Your email stays portable. Export your entire mailbox (reconstructed from raw R2 `.eml` blobs) as a standard `mbox` archive at any time:

```bash
curl -L -H "Authorization: Bearer cmail_tok_your_admin_token" \
  https://mail.example.com/api/v1/export/mbox \
  -o cmail-export.mbox
```

You can also trigger the same download directly from the authenticated web UI (`GET /api/v1/export/mbox`, requires human session or `mail:admin` scope).
