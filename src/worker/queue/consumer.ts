import type { Env } from "../env";
import type {
  DeliveryStatus,
  MessageRecord,
  QueueJobMessage,
  RealtimeEvent,
  ThreadRecord,
} from "../../shared/types";

const AI_MODEL = "@cf/meta/llama-3.1-8b-instruct" as const;
const SPAM_THRESHOLD = 0.85;
const MAX_BODY_CHARS = 4000;

interface EnrichmentResult {
  summary: string;
  actions: string[];
  spam_score: number;
}

const DELIVERY_STATUS_MAP: Record<
  "email.delivered" | "email.bounced" | "email.complained",
  DeliveryStatus
> = {
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
};

function stripMarkdownFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function parseEnrichmentResponse(rawOutput: unknown): EnrichmentResult | null {
  let candidate: unknown = rawOutput;

  if (candidate && typeof candidate === "object" && "response" in candidate) {
    candidate = (candidate as { response?: unknown }).response;
  }

  let parsed: unknown;
  if (typeof candidate === "string") {
    const cleaned = stripMarkdownFences(candidate);
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf("{");
      const end = cleaned.lastIndexOf("}");
      if (start !== -1 && end > start) {
        try {
          parsed = JSON.parse(cleaned.slice(start, end + 1));
        } catch {
          return null;
        }
      } else {
        return null;
      }
    }
  } else if (candidate && typeof candidate === "object") {
    parsed = candidate;
  } else {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.summary !== "string") {
    return null;
  }
  if (!Array.isArray(obj.actions)) {
    return null;
  }
  if (typeof obj.spam_score !== "number" || !Number.isFinite(obj.spam_score)) {
    return null;
  }

  const actions = obj.actions
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const spamScore = Math.max(0, Math.min(1, obj.spam_score));

  return {
    summary: obj.summary.trim(),
    actions,
    spam_score: spamScore,
  };
}

async function broadcastBestEffort(
  env: Env,
  mailboxId: string,
  event: RealtimeEvent,
): Promise<void> {
  try {
    if (!env.MAILBOX_DO) {
      return;
    }
    const stub = env.MAILBOX_DO.getByName(mailboxId);
    await stub.broadcast(event);
  } catch (err) {
    console.warn("MailboxDO broadcast failed:", err);
  }
}

async function handleEnrichMessage(
  job: Extract<QueueJobMessage, { type: "enrich_message" }>,
  env: Env,
): Promise<void> {
  const message = await env.DB.prepare(
    "SELECT id, thread_id, mailbox_id, from_address, from_name, subject, text_body, html_body FROM messages WHERE id = ?",
  )
    .bind(job.messageId)
    .first<
      Pick<
        MessageRecord,
        | "id"
        | "thread_id"
        | "mailbox_id"
        | "from_address"
        | "from_name"
        | "subject"
        | "text_body"
        | "html_body"
      >
    >();

  if (!message) {
    return;
  }

  const thread = await env.DB.prepare(
    "SELECT id, mailbox_id, folder, spam_override FROM threads WHERE id = ?",
  )
    .bind(job.threadId)
    .first<Pick<ThreadRecord, "id" | "mailbox_id" | "folder" | "spam_override">>();

  if (!thread) {
    return;
  }

  const rawBody =
    message.text_body.trim() ||
    message.html_body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const truncatedBody = rawBody.slice(0, MAX_BODY_CHARS);

  const systemPrompt =
    "You are an email triage assistant. Analyze the email and respond ONLY with a strict JSON object with keys: " +
    '"summary" (1-2 sentence string), "actions" (array of short action item strings, empty array if none), ' +
    'and "spam_score" (number from 0.0 to 1.0 where 1.0 is certain spam). Do not include markdown fences or extra text.';

  const userPrompt = [
    `From: ${message.from_name ? `${message.from_name} <${message.from_address}>` : message.from_address}`,
    `Subject: ${message.subject}`,
    "",
    truncatedBody,
  ].join("\n");

  const gatewayOptions = env.AI_GATEWAY_ID
    ? { gateway: { id: env.AI_GATEWAY_ID } }
    : undefined;

  let aiResponse: unknown;
  try {
    aiResponse = await env.AI.run(
      AI_MODEL,
      {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      },
      gatewayOptions,
    );
  } catch (err) {
    console.warn("Workers AI enrichment failed:", err);
    return;
  }

  const parsed = parseEnrichmentResponse(aiResponse);
  if (!parsed) {
    console.warn("Workers AI returned invalid enrichment JSON for message:", job.messageId);
    return;
  }

  const shouldMoveToSpam =
    parsed.spam_score >= SPAM_THRESHOLD &&
    thread.spam_override === 0 &&
    thread.folder === "inbox";

  const nextFolder = shouldMoveToSpam ? "spam" : thread.folder;

  await env.DB.prepare(
    "UPDATE threads SET ai_summary = ?, ai_actions_json = ?, spam_score = ?, folder = ? WHERE id = ?",
  )
    .bind(
      parsed.summary,
      JSON.stringify(parsed.actions),
      parsed.spam_score,
      nextFolder,
      thread.id,
    )
    .run();

  await broadcastBestEffort(env, job.mailboxId, {
    type: "thread_updated",
    threadId: thread.id,
    mailboxId: job.mailboxId,
  });
}

async function handleDeliveryEvent(
  job: Extract<
    QueueJobMessage,
    { type: "email.delivered" | "email.bounced" | "email.complained" }
  >,
  env: Env,
): Promise<void> {
  const deliveryStatus = DELIVERY_STATUS_MAP[job.type];

  const message = await env.DB.prepare(
    "SELECT id, thread_id, mailbox_id FROM messages WHERE rfc_message_id = ? OR id = ? LIMIT 1",
  )
    .bind(job.messageId, job.messageId)
    .first<Pick<MessageRecord, "id" | "thread_id" | "mailbox_id">>();

  if (!message) {
    return;
  }

  await env.DB.prepare(
    "UPDATE messages SET delivery_status = ? WHERE rfc_message_id = ? OR id = ?",
  )
    .bind(deliveryStatus, job.messageId, job.messageId)
    .run();

  await broadcastBestEffort(env, message.mailbox_id, {
    type: "delivery_updated",
    messageId: message.id,
    threadId: message.thread_id,
    deliveryStatus,
  });
}

export async function processQueueJob(
  job: QueueJobMessage,
  env: Env,
): Promise<void> {
  switch (job.type) {
    case "enrich_message":
      await handleEnrichMessage(job, env);
      return;
    case "email.delivered":
    case "email.bounced":
    case "email.complained":
      await handleDeliveryEvent(job, env);
      return;
  }
}

export async function handleQueueBatch(
  batch: MessageBatch<QueueJobMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processQueueJob(message.body, env);
      message.ack();
    } catch (err) {
      console.error("Failed to process queue job:", err);
      message.retry();
    }
  }
}
