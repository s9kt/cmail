import { Hono } from "hono";
import type { QueueJobMessage } from "../shared/types";
import type { Env } from "./env";
import { authenticateRequest } from "./middleware/auth";
import { apiRoutes } from "./routes/api";
import { handleInboundEmail } from "./email/inbound";
import { handleQueueBatch } from "./queue/consumer";
import { createOAuthApp } from "./mcp/oauth";

export { MailboxDO } from "./do/mailbox-do";

const app = new Hono<{ Bindings: Env }>();

app.route("/api/v1", apiRoutes);

app.get("/ws", async (c) => {
  const auth = await authenticateRequest(c.req.raw, c.env);
  if (!auth) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const mailboxId = c.req.query("mailboxId") || "default";
  const stub = c.env.MAILBOX_DO.getByName(mailboxId);
  return stub.fetch(c.req.raw);
});

app.all("*", async (c) => {
  if (c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json({ error: "Not found" }, 404);
});

const fetchWithOAuthAndMcp = createOAuthApp(
  (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    return fetchWithOAuthAndMcp(request, env, ctx);
  },
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    await handleInboundEmail(message, env, ctx);
  },
  async queue(batch: MessageBatch<QueueJobMessage>, env: Env): Promise<void> {
    await handleQueueBatch(batch, env);
  },
} satisfies ExportedHandler<Env, QueueJobMessage>;
