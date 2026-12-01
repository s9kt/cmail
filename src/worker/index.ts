import { Hono } from "hono";
import { BRAND } from "../shared/brand";
import type { Env } from "./env";

export { MailboxDO } from "./do/mailbox-do";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/v1/health", (c) => {
  return c.json({ ok: true, service: BRAND.name });
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
