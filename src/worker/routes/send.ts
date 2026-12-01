import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Env } from "../env";
import {
  authMiddleware,
  requireScope,
  type AppVariables,
} from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/ratelimit";
import {
  OutboundError,
  createDraft,
  submitSendOrApproval,
} from "../email/outbound";

const sendBodySchema = z.object({
  from: z.string().email(),
  to: z.array(z.string().email()).min(1),
  cc: z.array(z.string().email()).optional(),
  subject: z.string().min(1),
  textBody: z.string(),
  htmlBody: z.string().optional(),
  threadId: z.string().nullable().optional(),
  inReplyTo: z.string().nullable().optional(),
  references: z.array(z.string()).optional(),
  rationale: z.string().optional(),
});

const draftBodySchema = z.object({
  from: z.string().email(),
  to: z.array(z.string().email()).optional(),
  cc: z.array(z.string().email()).optional(),
  subject: z.string().optional(),
  textBody: z.string().optional(),
  htmlBody: z.string().optional(),
  threadId: z.string().nullable().optional(),
  inReplyTo: z.string().nullable().optional(),
  references: z.array(z.string()).optional(),
});

export const sendRoutes = new Hono<{
  Bindings: Env;
  Variables: AppVariables;
}>();

sendRoutes.post(
  "/send",
  authMiddleware,
  requireScope("mail:send:approval", "mail:send:direct"),
  rateLimitMiddleware(10),
  async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = sendBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Validation failed", details: parsed.error.flatten() },
        400,
      );
    }

    const auth = c.get("auth");
    try {
      const result = await submitSendOrApproval(c.env, auth, parsed.data);
      const status: ContentfulStatusCode =
        result.status === "sent" ? 201 : 202;
      return c.json(result, status);
    } catch (err) {
      if (err instanceof OutboundError) {
        return c.json(
          { error: err.message },
          err.status as ContentfulStatusCode,
        );
      }
      throw err;
    }
  },
);

sendRoutes.post(
  "/drafts",
  authMiddleware,
  requireScope("mail:draft"),
  rateLimitMiddleware(2),
  async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const parsed = draftBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        { error: "Validation failed", details: parsed.error.flatten() },
        400,
      );
    }

    const auth = c.get("auth");
    try {
      const result = await createDraft(c.env, auth, parsed.data);
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof OutboundError) {
        return c.json(
          { error: err.message },
          err.status as ContentfulStatusCode,
        );
      }
      throw err;
    }
  },
);
