# cmail

Self-hosted, single-Cloudflare-account, agent-native email host running as one Cloudflare Worker (`src/worker/index.ts`) + React 19 SPA (`src/client/`) via `@cloudflare/vite-plugin@2` and the `cf` CLI. Uses D1 + FTS5 (`migrations/0001_init.sql`), R2 (`MAIL_BUCKET`), KV (`OAUTH_KV`), Queues (`JOBS_QUEUE`), Workers AI, Email Routing/Sending (`EMAIL`), Workers Rate Limiting (`AGENT_RATE_LIMITER`), and Hibernatable WebSocket Durable Objects (`MailboxDO`).

## Layout

- `src/shared/` — Shared domain types, scopes (`ALL_SCOPES`), and brand constants (`brand.ts`).
- `src/worker/` — Hono REST API (`routes/api.ts` exports `AppType` for `hono/client`), dual-plane auth (`middleware/auth.ts`), weighted rate limiter (`middleware/ratelimit.ts`), inbound/outbound email (`email/`), MCP SDK v2 + OAuth 2.1 (`mcp/`), Queue consumer (`queue/consumer.ts`), and `MailboxDO` (`do/mailbox-do.ts`).
- `src/client/` — React 19 + Tailwind v4 + TanStack Query 3-pane SPA (`rpc.ts`, `hooks/useShortcuts.ts`, `components/`).
- `scripts/setup.ts` — Idempotent zero-dashboard provisioning via `cf` CLI; writes `.env`.
- `migrations/` — D1 SQLite + FTS5 schema migrations (auto-applied in Vitest via `test/apply-migrations.ts`).
- `test/` — Vitest 4 + `@cloudflare/vitest-pool-workers` integration tests running in local Miniflare.

## Dev, Build, Test & Deploy

Package manager: `pnpm` (`pnpm-workspace.yaml` approves `esbuild`, `workerd`, `core-js-pure` build scripts).

- Local dev (Worker + SPA HMR): `cp .dev.vars.example .dev.vars && pnpm run dev`
- Typecheck: `pnpm run typecheck` (`tsc --noEmit`)
- Run all tests: `pnpm test` (`vitest run`)
- Run a single test file: `pnpm test test/mcp.test.ts`
- Production build: `pnpm run build` (`vite build`, outputs to `.cloudflare/output/`)
- Provision Cloudflare resources & `.env`: `pnpm run setup -- --domain <domain> --email <owner@email> --yes` (supports `--dry-run`, `--ai-gateway <id>`)
- Deploy to Cloudflare: `pnpm run deploy` (`vite build && cf deploy`)

## Configuration

- `.env` (gitignored) holds live domain and Cloudflare resource IDs; `example.env` (tracked) is the placeholder template.
- `cloudflare.config.ts` loads `.env` dynamically for `vite build` and `cf deploy`. Never hardcode personal domains or real Cloudflare IDs in `cloudflare.config.ts` or `wrangler.jsonc`.
- `wrangler.jsonc` keeps placeholder IDs and is used solely by `vitest.config.ts` (`@cloudflare/vitest-pool-workers`).

## Conventions

- **Auth planes**: Human requests verify `Cf-Access-Jwt-Assertion` against Access JWKS (`DEV_AUTH_BYPASS=true` + `X-Dev-User` only in dev/test). Agents use either OAuth 2.1 (`@cloudflare/workers-oauth-provider` v1 on `/mcp`, `/authorize`, `/token`, `/oauth/register`) or SHA-256 hashed static Bearer tokens (`cmail_tok_...`).
- **Agent send safety**: Default send scope is `mail:send:approval` (inserts into `approval_queue`, returns `202`); `mail:send:direct` is opt-in. Every agent mutation/MCP call logs via `logAudit()` to `agent_audit_log`.
- **MCP content boundary**: `get_thread` in `src/worker/mcp/tools.ts` tags inbound email payloads with `untrusted_external_content: true`. Client HTML rendering sanitizes with DOMPurify and strips external images by default.
- **Email Service sending**: `src/worker/email/outbound.ts` calls `env.EMAIL.send()` with structured fields and only allowlisted threading headers (`In-Reply-To`, `References`) — never platform-controlled headers (`Date`, `Message-ID`).
- **Commits**: Conventional commits (`feat:`, `fix:`, `chore:`, `docs:`).

## Pitfalls

- **`cf` CLI vs `wrangler`**: Deploy and provisioning use `cf` (`cf@1.0.0-rc.7` + `cloudflare.config.ts`), not `wrangler deploy`. Use `pnpm exec cf auth whoami --json` (not `cf auth status`).
- **Two config files**: `cloudflare.config.ts` uses `bindings.r2({ name })` (not `bucket`) and omits `assets.directory` (`@cloudflare/vite-plugin@2` manages assets automatically). Keep `compatibility_date` / `compatibilityDate` at `2026-08-22` so local `miniflare`/`workerd` in Vitest boots.
- **Local workerd rate-limit `delta`**: Older local `workerd` binaries reject `delta` in `AGENT_RATE_LIMITER.limit({ key, delta })`; `src/worker/middleware/ratelimit.ts` intentionally falls back to `{ key }` on that error.
- **Static Assets & Cloudflare Access**: Workers with Static Assets do not receive `ctx.access`; always verify the `Cf-Access-Jwt-Assertion` header. Keep `/mcp`, `/mcp/*`, `/.well-known/*`, `/token`, `/oauth/register`, and `/api/v1/health` on Cloudflare Access Bypass policies while keeping `/authorize` behind Access.
- **Optional Free-tier bindings**: `env.MAIL_BUCKET` (R2) and `env.JOBS_QUEUE` (Queues) are optional in `Env`; `inbound.ts` falls back to `ctx.waitUntil(processQueueJob(...))` when `JOBS_QUEUE` is unbound.
