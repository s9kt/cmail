import { useMemo, useState, type RefObject } from "react";
import DOMPurify from "dompurify";
import {
  Archive,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  Mail,
  Paperclip,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import {
  downloadWithAuth,
  type AttachmentRecord,
  type DeliveryStatus,
  type MessageRecord,
  type ThreadDetail,
} from "../rpc";

export interface ThreadViewProps {
  detail: ThreadDetail | null;
  isLoading: boolean;
  defaultFromAddress: string;
  replyTextareaRef: RefObject<HTMLTextAreaElement | null>;
  isSendingReply: boolean;
  isSavingDraft: boolean;
  onBackMobile: () => void;
  onArchive: () => void;
  onTrash: () => void;
  onToggleStar: () => void;
  onMarkUnread: () => void;
  onNotSpam: () => void;
  onSendReply: (body: string) => Promise<void>;
  onSaveDraft: (body: string) => Promise<void>;
}

function parseAddressList(jsonStr: string): string[] {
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
        .filter(Boolean);
    }
  } catch {
    // ignore
  }
  return [];
}

function parseActionItems(jsonStr: string | null): string[] {
  if (!jsonStr) return [];
  try {
    const parsed = JSON.parse(jsonStr) as unknown;
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object") {
            const obj = item as Record<string, unknown>;
            if (typeof obj.text === "string") return obj.text;
            if (typeof obj.action === "string") return obj.action;
            if (typeof obj.title === "string") return obj.title;
          }
          return "";
        })
        .filter(Boolean);
    }
  } catch {
    // ignore
  }
  return [];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function sanitizeEmailHtml(
  rawHtml: string,
  allowExternalImages: boolean,
): { html: string; blockedImagesCount: number } {
  const cleanFragment = DOMPurify.sanitize(rawHtml, {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["onerror", "onload", "onclick"],
  });

  const container = document.createElement("div");
  container.appendChild(cleanFragment);

  let blockedImagesCount = 0;

  container.querySelectorAll("a").forEach((anchor) => {
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
  });

  container.querySelectorAll("img").forEach((img) => {
    const src = (img.getAttribute("src") ?? "").trim();
    const isExternal =
      src.startsWith("http://") ||
      src.startsWith("https://") ||
      src.startsWith("//");
    if (isExternal && !allowExternalImages) {
      blockedImagesCount++;
      img.remove();
    }
  });

  return { html: container.innerHTML, blockedImagesCount };
}

function DeliveryPill({ status }: { status: DeliveryStatus }) {
  const styles: Record<DeliveryStatus, string> = {
    queued: "border-zinc-700 bg-zinc-800/80 text-zinc-300",
    sent: "border-sky-500/30 bg-sky-500/15 text-sky-300",
    delivered: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
    bounced: "border-rose-500/30 bg-rose-500/15 text-rose-300",
    complained: "border-amber-500/30 bg-amber-500/15 text-amber-300",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${styles[status]}`}
    >
      {status}
    </span>
  );
}

function MessageCard({
  message,
  attachments,
  allowExternalImages,
  onAllowExternalImages,
}: {
  message: MessageRecord;
  attachments: AttachmentRecord[];
  allowExternalImages: boolean;
  onAllowExternalImages: () => void;
}) {
  const toList = useMemo(() => parseAddressList(message.to_json), [message.to_json]);
  const ccList = useMemo(() => parseAddressList(message.cc_json), [message.cc_json]);

  const sanitized = useMemo(() => {
    if (!message.html_body) return null;
    return sanitizeEmailHtml(message.html_body, allowExternalImages);
  }, [message.html_body, allowExternalImages]);

  const handleDownloadAttachment = async (att: AttachmentRecord) => {
    const url = `/api/v1/attachments/${encodeURIComponent(att.id)}`;
    if (import.meta.env.DEV) {
      await downloadWithAuth(url, att.filename || "attachment");
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <article className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-4 space-y-3">
      {/* Message header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-800/70 pb-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-zinc-100">
              {message.from_name || message.from_address}
            </span>
            {message.from_name && (
              <span className="text-xs text-zinc-500">
                &lt;{message.from_address}&gt;
              </span>
            )}
            {message.direction === "draft" && (
              <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                Draft
              </span>
            )}
            {message.direction === "outbound" && message.delivery_status && (
              <DeliveryPill status={message.delivery_status} />
            )}
          </div>
          <div className="text-xs text-zinc-500 space-x-2">
            {toList.length > 0 && <span>To: {toList.join(", ")}</span>}
            {ccList.length > 0 && <span>Cc: {ccList.join(", ")}</span>}
          </div>
        </div>
        <time className="shrink-0 text-xs text-zinc-500 tabular-nums">
          {formatTimestamp(message.received_at)}
        </time>
      </div>

      {/* External images blocked banner */}
      {sanitized && sanitized.blockedImagesCount > 0 && !allowExternalImages && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-xs text-zinc-400">
          <span className="flex items-center gap-2">
            <ImageIcon className="h-3.5 w-3.5 text-zinc-500" />
            {sanitized.blockedImagesCount} external{" "}
            {sanitized.blockedImagesCount === 1 ? "image" : "images"} hidden for
            privacy.
          </span>
          <button
            type="button"
            onClick={onAllowExternalImages}
            className="font-medium text-indigo-400 hover:text-indigo-300 cursor-pointer"
          >
            Show external images
          </button>
        </div>
      )}

      {/* Body */}
      {sanitized ? (
        <div
          className="email-prose"
          dangerouslySetInnerHTML={{ __html: sanitized.html }}
        />
      ) : (
        <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-zinc-200">
          {message.text_body || "(empty message)"}
        </pre>
      )}

      {/* Attachments */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-zinc-800/70 pt-3">
          {attachments.map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => void handleDownloadAttachment(att)}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950/90 px-2.5 py-1.5 text-xs text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 cursor-pointer"
            >
              <Paperclip className="h-3.5 w-3.5 text-zinc-500" />
              <span className="max-w-48 truncate font-medium">
                {att.filename}
              </span>
              <span className="text-[11px] text-zinc-500">
                {formatBytes(att.size_bytes)}
              </span>
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

export function ThreadView({
  detail,
  isLoading,
  defaultFromAddress,
  replyTextareaRef,
  isSendingReply,
  isSavingDraft,
  onBackMobile,
  onArchive,
  onTrash,
  onToggleStar,
  onMarkUnread,
  onNotSpam,
  onSendReply,
  onSaveDraft,
}: ThreadViewProps) {
  const [aiExpanded, setAiExpanded] = useState(true);
  const [replyText, setReplyText] = useState("");
  const [allowImagesByMsg, setAllowImagesByMsg] = useState<Record<string, boolean>>({});
  const [replyError, setReplyError] = useState<string | null>(null);

  const actionItems = useMemo(
    () => parseActionItems(detail?.thread.ai_actions_json ?? null),
    [detail?.thread.ai_actions_json],
  );

  const attachmentsByMsg = useMemo(() => {
    const map = new Map<string, AttachmentRecord[]>();
    for (const att of detail?.attachments ?? []) {
      const list = map.get(att.message_id) ?? [];
      list.push(att);
      map.set(att.message_id, list);
    }
    return map;
  }, [detail?.attachments]);

  if (isLoading) {
    return (
      <div className="flex flex-1 flex-col p-6 space-y-4">
        <div className="h-7 w-1/2 animate-pulse rounded bg-zinc-900" />
        <div className="h-36 animate-pulse rounded-xl bg-zinc-900/70" />
        <div className="h-48 animate-pulse rounded-xl bg-zinc-900/70" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="hidden flex-1 flex-col items-center justify-center p-8 text-center md:flex">
        <div className="rounded-full bg-zinc-900 p-4 text-zinc-600 ring-1 ring-zinc-800">
          <Mail className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-sm font-medium text-zinc-300">
          Select a conversation
        </h2>
        <p className="mt-1 max-w-xs text-xs text-zinc-500">
          Use <kbd className="rounded bg-zinc-900 px-1 py-0.5 font-mono">j</kbd> /{" "}
          <kbd className="rounded bg-zinc-900 px-1 py-0.5 font-mono">k</kbd> to
          navigate and{" "}
          <kbd className="rounded bg-zinc-900 px-1 py-0.5 font-mono">Enter</kbd> to
          open.
        </p>
      </div>
    );
  }

  const { thread, messages, labels } = detail;
  const hasAiCard = Boolean(thread.ai_summary) || actionItems.length > 0;
  const isStarred = thread.is_starred === 1;

  const handleSend = async () => {
    if (!replyText.trim()) return;
    setReplyError(null);
    try {
      await onSendReply(replyText);
      setReplyText("");
    } catch (err) {
      setReplyError(err instanceof Error ? err.message : "Failed to send reply");
    }
  };

  const handleSaveDraft = async () => {
    if (!replyText.trim()) return;
    setReplyError(null);
    try {
      await onSaveDraft(replyText);
      setReplyText("");
    } catch (err) {
      setReplyError(err instanceof Error ? err.message : "Failed to save draft");
    }
  };

  return (
    <section className="flex h-full flex-1 flex-col bg-zinc-950 min-w-0">
      {/* Top toolbar */}
      <header className="flex items-center justify-between gap-3 border-b border-zinc-800/90 px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 md:hidden cursor-pointer"
            aria-label="Back to thread list"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-zinc-100">
              {thread.subject || "(no subject)"}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-400">
                {thread.folder}
              </span>
              {labels.map((lbl) => (
                <span
                  key={lbl.id}
                  className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300"
                  style={{
                    borderColor: lbl.color ? `${lbl.color}55` : undefined,
                  }}
                >
                  {lbl.name}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleStar}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-amber-400 cursor-pointer"
            title="Star (s)"
          >
            <Star
              className={`h-4 w-4 ${isStarred ? "fill-amber-400 text-amber-400" : ""}`}
            />
          </button>
          <button
            type="button"
            onClick={onArchive}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
            title="Archive (e)"
          >
            <Archive className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onTrash}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400 cursor-pointer"
            title="Trash (#)"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onMarkUnread}
            className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
          >
            Mark unread
          </button>
        </div>
      </header>

      {/* Scrollable thread body */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
        {/* Not Spam banner */}
        {thread.folder === "spam" && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-amber-400 shrink-0" />
              <span>
                This conversation is in Spam
                {thread.spam_score !== null
                  ? ` (score: ${thread.spam_score.toFixed(2)})`
                  : ""}
                . Move it back to Inbox if it looks safe.
              </span>
            </div>
            <button
              type="button"
              onClick={onNotSpam}
              className="rounded-lg bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-100 ring-1 ring-amber-500/40 transition hover:bg-amber-500/30 cursor-pointer"
            >
              Not Spam
            </button>
          </div>
        )}

        {/* Collapsible AI Summary + Extracted Action Items */}
        {hasAiCard && (
          <div className="rounded-xl border border-indigo-500/25 bg-indigo-950/20">
            <button
              type="button"
              onClick={() => setAiExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
                <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
                AI Summary & Action Items
              </span>
              {aiExpanded ? (
                <ChevronDown className="h-4 w-4 text-indigo-400" />
              ) : (
                <ChevronRight className="h-4 w-4 text-indigo-400" />
              )}
            </button>
            {aiExpanded && (
              <div className="border-t border-indigo-500/15 px-4 py-3 space-y-3 text-xs">
                {thread.ai_summary && (
                  <p className="leading-relaxed text-zinc-200">
                    {thread.ai_summary}
                  </p>
                )}
                {actionItems.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-indigo-300/80">
                      Action Items
                    </div>
                    <ul className="space-y-1">
                      {actionItems.map((item, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2 text-zinc-300"
                        >
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Messages */}
        <div className="space-y-3">
          {messages.map((msg) => (
            <MessageCard
              key={msg.id}
              message={msg}
              attachments={attachmentsByMsg.get(msg.id) ?? []}
              allowExternalImages={Boolean(allowImagesByMsg[msg.id])}
              onAllowExternalImages={() =>
                setAllowImagesByMsg((prev) => ({ ...prev, [msg.id]: true }))
              }
            />
          ))}
        </div>
      </div>

      {/* Inline reply box */}
      <div className="border-t border-zinc-800/90 bg-zinc-950 p-3 sm:p-4">
        {replyError && (
          <div className="mb-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
            {replyError}
          </div>
        )}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 focus-within:border-indigo-500/60 focus-within:ring-1 focus-within:ring-indigo-500/30">
          <div className="flex items-center justify-between border-b border-zinc-800/70 px-3 py-1.5 text-[11px] text-zinc-500">
            <span>Reply as {defaultFromAddress}</span>
            <span>⌘/Ctrl + Enter to send</span>
          </div>
          <textarea
            ref={replyTextareaRef}
            rows={3}
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder="Write a reply… (press r to focus)"
            className="w-full resize-none bg-transparent px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none"
          />
          <div className="flex items-center justify-end gap-2 border-t border-zinc-800/70 px-3 py-2">
            <button
              type="button"
              disabled={!replyText.trim() || isSavingDraft || isSendingReply}
              onClick={() => void handleSaveDraft()}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              {isSavingDraft ? "Saving…" : "Save Draft"}
            </button>
            <button
              type="button"
              disabled={!replyText.trim() || isSendingReply}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              {isSendingReply ? "Sending…" : "Send Reply"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
