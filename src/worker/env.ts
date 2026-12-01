import type { MailboxDO } from "./do/mailbox-do";
import type { QueueJobMessage } from "../shared/types";

export interface EmailAddressInput {
  email: string;
  name: string;
}

export interface EmailAttachmentInput {
  content: string | ArrayBuffer | ArrayBufferView;
  filename: string;
  type: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

export interface EmailMessageBuilderInput {
  to?: string | EmailAddressInput | (string | EmailAddressInput)[];
  cc?: string | EmailAddressInput | (string | EmailAddressInput)[];
  bcc?: string | EmailAddressInput | (string | EmailAddressInput)[];
  from: string | EmailAddressInput;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string | EmailAddressInput;
  attachments?: EmailAttachmentInput[];
  headers?: Record<string, string>;
}

export interface EmailSendResult {
  messageId: string;
}

export interface SendEmailBinding {
  send(message: EmailMessageBuilderInput): Promise<EmailSendResult>;
}

export interface RateLimitBinding {
  limit(options: { key: string; delta?: number }): Promise<{ success: boolean }>;
}

export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  MAIL_BUCKET?: R2Bucket;
  OAUTH_KV: KVNamespace;
  JOBS_QUEUE?: Queue<QueueJobMessage>;
  MAILBOX_DO: DurableObjectNamespace<MailboxDO>;
  AI: Ai;
  EMAIL: SendEmailBinding;
  AGENT_RATE_LIMITER: RateLimitBinding;
  PRIMARY_DOMAIN: string;
  PUBLIC_URL: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  AI_GATEWAY_ID?: string;
  DEV_AUTH_BYPASS?: string;
}
