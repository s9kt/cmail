import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { hc } from "hono/client";
import type { AppType } from "../worker/routes/api";
import type {
  ApiTokenRecord,
  ApprovalRecord,
  ApprovalStatus,
  AttachmentRecord,
  AuditLogRecord,
  AuthContext,
  DeliveryStatus,
  Folder,
  LabelRecord,
  MailboxRecord,
  MessageRecord,
  RealtimeEvent,
  Scope,
  ThreadRecord,
} from "../shared/types";

export type {
  ApiTokenRecord,
  ApprovalRecord,
  ApprovalStatus,
  AttachmentRecord,
  AuditLogRecord,
  AuthContext,
  DeliveryStatus,
  Folder,
  LabelRecord,
  MailboxRecord,
  MessageRecord,
  RealtimeEvent,
  Scope,
  ThreadRecord,
};

export interface ThreadWithLabels extends ThreadRecord {
  labels: LabelRecord[];
}

export interface ThreadDetail {
  thread: ThreadRecord;
  messages: MessageRecord[];
  attachments: AttachmentRecord[];
  labels: LabelRecord[];
}

export interface SearchResult {
  message_id: string;
  thread_id: string;
  subject: string;
  from_address: string;
  match_snippet: string;
  rank: number;
  mailbox_id: string;
  folder: Folder;
  is_starred: number;
  unread_count: number;
  message_count: number;
  last_message_at: string;
  thread_snippet: string;
}

export interface MailboxesResponse {
  mailboxes: MailboxRecord[];
  pendingApprovals: number;
  unreadCounts: Record<Folder, number>;
}

export interface ThreadPatch {
  folder?: Folder;
  isStarred?: boolean;
  isRead?: boolean;
  spamOverride?: boolean;
  addLabels?: string[];
  removeLabels?: string[];
}

export interface SendPayload {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  rationale?: string;
}

export interface DraftPayload {
  from: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  textBody?: string;
  htmlBody?: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
}

export interface CreateTokenPayload {
  name: string;
  scopes: Scope[];
  allowedAddresses?: string[] | null;
}

export interface CreateTokenResponse extends ApiTokenRecord {
  token: string;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function inferInstanceDomain(): string {
  if (typeof window === "undefined") return "localhost";
  const host = window.location.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    /^\d+(\.\d+){3}$/.test(host) ||
    host.includes(":")
  ) {
    return host || "localhost";
  }
  const parts = host.split(".");
  if (
    parts.length >= 3 &&
    (parts[0] === "mail" || parts[0] === "cmail" || parts[0] === "www")
  ) {
    return parts.slice(1).join(".");
  }
  return host;
}

export function getAuthHeaders(): Record<string, string> {
  if (import.meta.env.DEV) {
    return { "X-Dev-User": `me@${inferInstanceDomain()}` };
  }
  return {};
}

export const rpcClient = hc<AppType>("/api/v1", {
  headers: getAuthHeaders,
});

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const authHeaders = getAuthHeaders();
  for (const [k, v] of Object.entries(authHeaders)) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`/api/v1${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) message = errBody.error;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(message, res.status);
  }

  return (await res.json()) as T;
}

export async function downloadWithAuth(path: string, filename: string): Promise<void> {
  const res = await fetch(path, { headers: getAuthHeaders() });
  if (!res.ok) {
    throw new ApiError(`Download failed (${res.status})`, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const api = {
  getMe: () => apiFetch<{ auth: AuthContext; domain: string }>("/me"),

  getMailboxes: (mailboxId?: string) => {
    const qs = mailboxId ? `?mailboxId=${encodeURIComponent(mailboxId)}` : "";
    return apiFetch<MailboxesResponse>(`/mailboxes${qs}`);
  },

  createMailbox: (payload: { localPart: string; displayName?: string }) =>
    apiFetch<{ mailbox: MailboxRecord }>("/mailboxes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listThreads: (params: {
    folder?: Folder;
    label?: string;
    mailboxId?: string;
    unreadOnly?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.folder) qs.set("folder", params.folder);
    if (params.label) qs.set("label", params.label);
    if (params.mailboxId) qs.set("mailboxId", params.mailboxId);
    if (params.unreadOnly) qs.set("unreadOnly", "true");
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const query = qs.toString();
    return apiFetch<{ threads: ThreadWithLabels[]; limit: number; offset: number }>(
      `/threads${query ? `?${query}` : ""}`,
    );
  },

  getThread: (id: string) => apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(id)}`),

  updateThread: (id: string, patch: ThreadPatch) =>
    apiFetch<ThreadDetail>(`/threads/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  search: (q: string, limit = 30) => {
    const qs = new URLSearchParams({ q, limit: String(limit) });
    return apiFetch<{ query: string; results: SearchResult[] }>(`/search?${qs.toString()}`);
  },

  sendEmail: (payload: SendPayload) =>
    apiFetch<
      | { status: "sent"; messageId: string; threadId: string; rfcMessageId: string }
      | { status: "pending_approval"; approvalId: string }
    >("/send", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  createDraft: (payload: DraftPayload) =>
    apiFetch<{ messageId: string; threadId: string }>("/drafts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listApprovals: (status?: ApprovalStatus) => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : "";
    return apiFetch<{ approvals: ApprovalRecord[] }>(`/approvals${qs}`);
  },

  approveRequest: (
    id: string,
    overrides?: { subject?: string; textBody?: string; htmlBody?: string },
  ) =>
    apiFetch<{
      approvalId: string;
      status: "approved";
      messageId: string;
      threadId: string;
      rfcMessageId: string;
    }>(`/approvals/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body: JSON.stringify(overrides ?? {}),
    }),

  rejectRequest: (id: string) =>
    apiFetch<{ approvalId: string; status: "rejected" }>(
      `/approvals/${encodeURIComponent(id)}/reject`,
      { method: "POST" },
    ),

  listTokens: () => apiFetch<{ tokens: ApiTokenRecord[] }>("/tokens"),

  createToken: (payload: CreateTokenPayload) =>
    apiFetch<CreateTokenResponse>("/tokens", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  revokeToken: (id: string) =>
    apiFetch<{ ok: true; id: string }>(`/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listAudit: (limit = 50, offset = 0) =>
    apiFetch<{ entries: AuditLogRecord[]; limit: number; offset: number }>(
      `/audit?limit=${limit}&offset=${offset}`,
    ),
};

export type RealtimeStatus = "connecting" | "connected" | "disconnected";

export function useRealtimeSync(
  mailboxId: string | undefined,
  onEvent?: (event: RealtimeEvent) => void,
): RealtimeStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>("disconnected");
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setStatus("connecting");

      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const qs = mailboxId ? `?mailboxId=${encodeURIComponent(mailboxId)}` : "";
      const url = `${proto}//${window.location.host}/ws${qs}`;

      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setStatus("connected");
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 30_000);
      };

      ws.onmessage = (msg) => {
        if (disposed || typeof msg.data !== "string" || msg.data === "pong") return;
        try {
          const event = JSON.parse(msg.data) as RealtimeEvent;
          onEventRef.current?.(event);

          switch (event.type) {
            case "new_message":
            case "thread_updated":
              void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
              void queryClient.invalidateQueries({ queryKey: ["threads"] });
              void queryClient.invalidateQueries({ queryKey: ["thread", event.threadId] });
              break;
            case "delivery_updated":
              void queryClient.invalidateQueries({ queryKey: ["thread", event.threadId] });
              void queryClient.invalidateQueries({ queryKey: ["threads"] });
              break;
            case "approval_requested":
            case "approval_resolved":
              void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
              void queryClient.invalidateQueries({ queryKey: ["approvals"] });
              void queryClient.invalidateQueries({ queryKey: ["audit"] });
              break;
          }
        } catch {
          // ignore non-JSON messages
        }
      };

      ws.onclose = () => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (disposed) return;
        setStatus("disconnected");
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = Math.min(30_000, 1000 * Math.pow(2, attempt));
      attempt = Math.min(attempt + 1, 6);
      reconnectTimer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      ws?.close();
    };
  }, [mailboxId, queryClient]);

  return status;
}
