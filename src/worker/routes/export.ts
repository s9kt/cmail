import { Hono } from "hono";
import type { MessageRecord } from "../../shared/types";
import type { Env } from "../env";
import { requireScope, type AppVariables } from "../middleware/auth";

function formatMboxDate(isoOrDate: string): string {
  const parsed = new Date(isoOrDate);
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const dayName = days[date.getUTCDay()];
  const monthName = months[date.getUTCMonth()];
  const dayNum = String(date.getUTCDate()).padStart(2, " ");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  const year = date.getUTCFullYear();
  return `${dayName} ${monthName} ${dayNum} ${hh}:${mm}:${ss} ${year}`;
}

function parseAddressList(jsonStr: string): string {
  try {
    const parsed = JSON.parse(jsonStr) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "address" in item) {
            return String((item as { address: unknown }).address);
          }
          if (item && typeof item === "object" && "email" in item) {
            return String((item as { email: unknown }).email);
          }
          return "";
        })
        .filter(Boolean)
        .join(", ");
    }
  } catch {
    // ignore malformed json
  }
  return "";
}

function synthesizeRawEmail(msg: MessageRecord): string {
  const headers: string[] = [];
  const fromHeader = msg.from_name
    ? `${msg.from_name} <${msg.from_address}>`
    : msg.from_address;
  headers.push(`From: ${fromHeader}`);

  const toHeader = parseAddressList(msg.to_json);
  if (toHeader) headers.push(`To: ${toHeader}`);

  const ccHeader = parseAddressList(msg.cc_json);
  if (ccHeader) headers.push(`Cc: ${ccHeader}`);

  headers.push(`Subject: ${msg.subject || "(no subject)"}`);

  const dateObj = new Date(msg.received_at);
  headers.push(
    `Date: ${Number.isNaN(dateObj.getTime()) ? new Date().toUTCString() : dateObj.toUTCString()}`,
  );

  if (msg.rfc_message_id) {
    headers.push(`Message-ID: ${msg.rfc_message_id}`);
  }
  headers.push("Content-Type: text/plain; charset=utf-8");

  return `${headers.join("\n")}\n\n${msg.text_body ?? ""}`;
}

function escapeMboxBody(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/^From /gm, ">From ");
}

export const exportRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

exportRoutes.get("/export/mbox", requireScope("mail:admin"), async (c) => {
  const messagesRes = await c.env.DB.prepare(
    "SELECT * FROM messages ORDER BY received_at ASC",
  ).all<MessageRecord>();

  const messages = messagesRes.results;
  const bucket = c.env.MAIL_BUCKET;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (const msg of messages) {
          let raw: string | null = null;
          if (bucket && msg.r2_raw_key) {
            const obj = await bucket.get(msg.r2_raw_key);
            if (obj) {
              raw = await obj.text();
            }
          }
          const content = escapeMboxBody(raw ?? synthesizeRawEmail(msg));
          const envelopeFrom = (msg.from_address || "MAILER-DAEMON").replace(/\s+/g, "");
          const mboxDate = formatMboxDate(msg.received_at);
          const entry = `From ${envelopeFrom} ${mboxDate}\n${content}\n\n`;
          controller.enqueue(encoder.encode(entry));
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/mbox",
      "Content-Disposition": 'attachment; filename="cmail-export.mbox"',
    },
  });
});
