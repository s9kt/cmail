export const ALL_SCOPES = [
  "mail:read",
  "mail:label",
  "mail:draft",
  "mail:send:approval",
  "mail:send:direct",
  "mail:admin",
] as const;

export type Scope = (typeof ALL_SCOPES)[number];

export type Folder = "inbox" | "sent" | "archive" | "trash" | "spam";

export type DeliveryStatus =
  | "queued"
  | "sent"
  | "delivered"
  | "bounced"
  | "complained";

export type ApprovalStatus = "pending" | "approved" | "rejected";

export type AuthContext =
  | {
      kind: "human";
      actorId: string;
      actorName: string;
      email: string;
      scopes: ["*"];
      allowedAddresses: null;
    }
  | {
      kind: "agent_token" | "agent_oauth";
      actorId: string;
      actorName: string;
      scopes: Scope[];
      allowedAddresses: string[] | null;
    };

export interface MailboxRecord {
  id: string;
  address: string;
  display_name: string;
  is_default: number;
  created_at: string;
}

export interface ThreadRecord {
  id: string;
  mailbox_id: string;
  subject: string;
  normalized_subject: string;
  snippet: string;
  last_message_at: string;
  message_count: number;
  unread_count: number;
  is_starred: number;
  folder: Folder;
  ai_summary: string | null;
  ai_actions_json: string | null;
  spam_score: number | null;
  spam_override: number;
  created_at: string;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  mailbox_id: string;
  rfc_message_id: string | null;
  in_reply_to: string | null;
  references_json: string;
  direction: "inbound" | "outbound" | "draft";
  delivery_status: DeliveryStatus | null;
  from_address: string;
  from_name: string;
  to_json: string;
  cc_json: string;
  subject: string;
  text_body: string;
  html_body: string;
  r2_raw_key: string;
  size_bytes: number;
  is_read: number;
  received_at: string;
  created_at: string;
}

export interface AttachmentRecord {
  id: string;
  message_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  r2_key: string;
}

export interface LabelRecord {
  id: string;
  mailbox_id: string;
  name: string;
  color: string;
}

export interface ApprovalRecord {
  id: string;
  actor_id: string;
  actor_name: string;
  thread_id: string | null;
  from_address: string;
  to_json: string;
  cc_json: string;
  subject: string;
  text_body: string;
  html_body: string;
  rationale: string;
  status: ApprovalStatus;
  reviewed_at: string | null;
  sent_message_id: string | null;
  created_at: string;
}

export interface ApiTokenRecord {
  id: string;
  name: string;
  token_prefix: string;
  scopes: Scope[];
  allowed_addresses: string[] | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  actor_id: string | null;
  actor_type: "human" | "agent_token" | "agent_oauth";
  action: string;
  target_id: string | null;
  metadata_json: string;
  created_at: string;
}

export type RealtimeEvent =
  | { type: "new_message"; threadId: string; messageId: string; mailboxId: string }
  | { type: "thread_updated"; threadId: string; mailboxId: string }
  | { type: "approval_requested"; approvalId: string; actorName: string; subject: string }
  | { type: "approval_resolved"; approvalId: string; status: ApprovalStatus }
  | { type: "delivery_updated"; messageId: string; threadId: string; deliveryStatus: DeliveryStatus };

export type QueueJobMessage =
  | {
      type: "enrich_message";
      messageId: string;
      threadId: string;
      mailboxId: string;
    }
  | {
      type: "email.delivered" | "email.bounced" | "email.complained";
      messageId: string;
      reason?: string;
    };
