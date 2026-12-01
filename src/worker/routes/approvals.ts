import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Env } from "../env";
import type { ApprovalRecord, ApprovalStatus } from "../../shared/types";
import {
  authMiddleware,
  hasScope,
  requireScope,
  type AppVariables,
} from "../middleware/auth";
import {
  OutboundError,
  broadcastBestEffort,
  dispatchEmail,
  resolveMailboxIdForAddress,
} from "../email/outbound";
import { logAudit } from "../lib/audit";

const VALID_STATUSES: readonly ApprovalStatus[] = [
  "pending",
  "approved",
  "rejected",
];

const approveOverrideSchema = z.object({
  subject: z.string().min(1).optional(),
  textBody: z.string().optional(),
  htmlBody: z.string().optional(),
});

export const approvalRoutes = new Hono<{
  Bindings: Env;
  Variables: AppVariables;
}>();

approvalRoutes.get(
  "/approvals",
  authMiddleware,
  requireScope("mail:read"),
  async (c) => {
    const auth = c.get("auth");
    const statusParam = c.req.query("status");

    if (
      statusParam &&
      !VALID_STATUSES.includes(statusParam as ApprovalStatus)
    ) {
      return c.json(
        { error: `Invalid status filter: ${statusParam}` },
        400,
      );
    }

    const isAdminOrHuman =
      auth.kind === "human" || hasScope(auth, "mail:admin");

    const conditions: string[] = [];
    const bindings: string[] = [];

    if (statusParam) {
      conditions.push("status = ?");
      bindings.push(statusParam);
    }

    if (!isAdminOrHuman) {
      conditions.push("actor_id = ?");
      bindings.push(auth.actorId);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT * FROM approval_queue ${whereClause} ORDER BY created_at DESC`;

    const stmt = c.env.DB.prepare(sql);
    const result =
      bindings.length > 0
        ? await stmt.bind(...bindings).all<ApprovalRecord>()
        : await stmt.all<ApprovalRecord>();

    return c.json({ approvals: result.results });
  },
);

approvalRoutes.post(
  "/approvals/:id/approve",
  authMiddleware,
  requireScope("mail:admin"),
  async (c) => {
    const auth = c.get("auth");
    const id = c.req.param("id");

    let overrides: z.infer<typeof approveOverrideSchema> = {};
    const contentLength = c.req.header("content-length");
    const contentType = c.req.header("content-type") ?? "";
    if (contentType.includes("application/json") || (contentLength && Number(contentLength) > 0)) {
      let rawBody: unknown;
      try {
        const text = await c.req.text();
        rawBody = text.trim() ? JSON.parse(text) : {};
      } catch {
        return c.json({ error: "Invalid JSON body" }, 400);
      }

      const parsed = approveOverrideSchema.safeParse(rawBody);
      if (!parsed.success) {
        return c.json(
          { error: "Validation failed", details: parsed.error.flatten() },
          400,
        );
      }
      overrides = parsed.data;
    }

    const approval = await c.env.DB.prepare(
      "SELECT * FROM approval_queue WHERE id = ? LIMIT 1",
    )
      .bind(id)
      .first<ApprovalRecord>();

    if (!approval) {
      return c.json({ error: "Approval not found" }, 404);
    }
    if (approval.status !== "pending") {
      return c.json(
        { error: `Approval already ${approval.status}` },
        409,
      );
    }

    const to = JSON.parse(approval.to_json) as string[];
    const cc = JSON.parse(approval.cc_json) as string[];
    const finalSubject = overrides.subject ?? approval.subject;
    const finalTextBody = overrides.textBody ?? approval.text_body;
    const finalHtmlBody = overrides.htmlBody ?? approval.html_body;

    try {
      const dispatched = await dispatchEmail(c.env, {
        from: approval.from_address,
        to,
        cc,
        subject: finalSubject,
        textBody: finalTextBody,
        htmlBody: finalHtmlBody || undefined,
        threadId: approval.thread_id,
      });

      await c.env.DB.prepare(
        `UPDATE approval_queue
         SET status = 'approved',
             subject = ?,
             text_body = ?,
             html_body = ?,
             reviewed_at = datetime('now'),
             sent_message_id = ?
         WHERE id = ?`,
      )
        .bind(
          finalSubject,
          finalTextBody,
          finalHtmlBody,
          dispatched.messageId,
          approval.id,
        )
        .run();

      await logAudit(c.env.DB, auth, "mail.approval.approved", approval.id, {
        sentMessageId: dispatched.messageId,
        threadId: dispatched.threadId,
        rfcMessageId: dispatched.rfcMessageId,
      });

      const mailboxId = await resolveMailboxIdForAddress(
        c.env,
        approval.from_address,
      );
      await broadcastBestEffort(c.env, mailboxId, {
        type: "approval_resolved",
        approvalId: approval.id,
        status: "approved",
      });

      return c.json({
        approvalId: approval.id,
        status: "approved" as const,
        messageId: dispatched.messageId,
        threadId: dispatched.threadId,
        rfcMessageId: dispatched.rfcMessageId,
      });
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

approvalRoutes.post(
  "/approvals/:id/reject",
  authMiddleware,
  requireScope("mail:admin"),
  async (c) => {
    const auth = c.get("auth");
    const id = c.req.param("id");

    const approval = await c.env.DB.prepare(
      "SELECT * FROM approval_queue WHERE id = ? LIMIT 1",
    )
      .bind(id)
      .first<ApprovalRecord>();

    if (!approval) {
      return c.json({ error: "Approval not found" }, 404);
    }
    if (approval.status !== "pending") {
      return c.json(
        { error: `Approval already ${approval.status}` },
        409,
      );
    }

    await c.env.DB.prepare(
      `UPDATE approval_queue
       SET status = 'rejected',
           reviewed_at = datetime('now')
       WHERE id = ?`,
    )
      .bind(approval.id)
      .run();

    await logAudit(c.env.DB, auth, "mail.approval.rejected", approval.id, {
      actorId: approval.actor_id,
      subject: approval.subject,
    });

    const mailboxId = await resolveMailboxIdForAddress(
      c.env,
      approval.from_address,
    );
    await broadcastBestEffort(c.env, mailboxId, {
      type: "approval_resolved",
      approvalId: approval.id,
      status: "rejected",
    });

    return c.json({
      approvalId: approval.id,
      status: "rejected" as const,
    });
  },
);
