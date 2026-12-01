import { useEffect, useMemo, useState, type RefObject } from "react";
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

const EXPLICIT_QUOTE_SELECTOR = [
  ".gmail_quote",
  ".gmail_quote_container",
  "#divRplyFwdMsg",
  "#appendonsend",
  ".yahoo_quoted",
  ".protonmail_quote",
  'blockquote[type="cite"]',
].join(", ");

function hasMeaningfulTextAfter(node: Node, root: HTMLElement): boolean {
  let current: Node | null = node;
  while (current && current !== root) {
    let sibling = current.nextSibling;
    while (sibling) {
      if ((sibling.textContent ?? "").trim().length > 0) {
        return true;
      }
      if (
        sibling.nodeType === Node.ELEMENT_NODE &&
        (sibling as Element).querySelector("img")
      ) {
        return true;
      }
      sibling = sibling.nextSibling;
    }
    current = current.parentNode;
  }
  return false;
}

function isAttributionNode(node: Node | null): boolean {
  if (!node) return false;
  const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 260) return false;
  return (
    (/^On\s.+wrote:$/i.test(text)) ||
    (/^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}$/i.test(text)) ||
    (/^From:\s/i.test(text) && /(Sent|Date):/i.test(text))
  );
}

function extractTrailingQuotedHtml(container: HTMLElement): string {
  const candidates = Array.from(
    container.querySelectorAll<HTMLElement>(EXPLICIT_QUOTE_SELECTOR),
  );

  // Fall back to top-level/nested blockquotes if no explicit client marker found.
  if (candidates.length === 0) {
    const blockquotes = Array.from(container.querySelectorAll("blockquote"));
    if (blockquotes.length > 0) {
      candidates.push(blockquotes[blockquotes.length - 1]);
    }
  }

  // Pick the earliest candidate that has no meaningful reply text after it
  // (preserves inline replies while collapsing trailing reply chains).
  let quoteTarget: HTMLElement | null = null;
  for (const el of candidates) {
    if (!hasMeaningfulTextAfter(el, container)) {
      quoteTarget = el;
      break;
    }
  }

  if (!quoteTarget) return "";

  const quotedWrapper = document.createElement("div");

  // Also capture an immediately preceding "On ... wrote:" attribution element
  // if it sits outside the quote container.
  let prev = quoteTarget.previousSibling;
  while (
    prev &&
    prev.nodeType === Node.TEXT_NODE &&
    !(prev.textContent ?? "").trim()
  ) {
    prev = prev.previousSibling;
  }
  const attributionNode = isAttributionNode(prev) ? prev : null;

  // Verify there is still meaningful content left before removing.
  const quoteTextLen =
    (quoteTarget.textContent ?? "").trim().length +
    (attributionNode ? (attributionNode.textContent ?? "").trim().length : 0);
  const totalTextLen = (container.textContent ?? "").trim().length;
  if (totalTextLen - quoteTextLen === 0 && container.querySelectorAll("img").length === 0) {
    return "";
  }

  if (attributionNode) {
    quotedWrapper.appendChild(attributionNode);
  }
  quotedWrapper.appendChild(quoteTarget);
  return quotedWrapper.innerHTML;
}

function sanitizeEmailHtml(
  rawHtml: string,
  allowExternalImages: boolean,
): { html: string; quotedHtml: string; blockedImagesCount: number } {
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

  const quotedHtml = extractTrailingQuotedHtml(container);
  return { html: container.innerHTML, quotedHtml, blockedImagesCount };
}

function splitPlainTextQuote(text: string): { body: string; quoted: string } {
  if (!text) return { body: "", quoted: "" };
  const lines = text.split(/\r?\n/);

  let splitIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const nextLine = lines[i + 1]?.trim() ?? "";

    const isOnWroteSingle = /^On\s.+wrote:$/i.test(line);
    const isOnWroteWrapped =
      /^On\s.+/i.test(line) && /wrote:$/i.test(nextLine) && line.length < 160;
    const isSeparator =
      /^-{2,}\s*(Original Message|Forwarded message)\s*-{2,}$/i.test(line);
    const isOutlookHeader =
      /^From:\s+.+$/i.test(line) &&
      lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date):\s+/i.test(l.trim()));

    if (isOnWroteSingle || isOnWroteWrapped || isSeparator || isOutlookHeader) {
      splitIdx = i;
      break;
    }
  }

  // Fallback: trailing block of ">" quoted lines with no non-quoted text after.
  if (splitIdx === -1) {
    let end = lines.length - 1;
    while (end >= 0 && lines[end].trim() === "") end--;
    if (end >= 0 && lines[end].trim().startsWith(">")) {
      let start = end;
      while (
        start > 0 &&
        (lines[start - 1].trim().startsWith(">") || lines[start - 1].trim() === "")
      ) {
        start--;
      }
      while (start <= end && lines[start].trim() === "") start++;
      if (start > 0) {
        splitIdx = start;
      }
    }
  }

  if (splitIdx <= 0) {
    return { body: text, quoted: "" };
  }

  const body = lines.slice(0, splitIdx).join("\n").trimEnd();
  const quoted = lines.slice(splitIdx).join("\n").trim();

  if (!body.trim() || !quoted) {
    return { body: text, quoted: "" };
  }

  return { body, quoted };
}

function DeliveryPill({ status }: { status: DeliveryStatus }) {
  const styles: Record<DeliveryStatus, string> = {
    queued: "border-neutral-700 bg-neutral-800/80 text-neutral-300",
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
  isFirstInThread,
  allowExternalImages,
  onAllowExternalImages,
}: {
  message: MessageRecord;
  attachments: AttachmentRecord[];
  isFirstInThread: boolean;
  allowExternalImages: boolean;
  onAllowExternalImages: () => void;
}) {
  const [showQuoted, setShowQuoted] = useState(isFirstInThread);
  const toList = useMemo(() => parseAddressList(message.to_json), [message.to_json]);
  const ccList = useMemo(() => parseAddressList(message.cc_json), [message.cc_json]);

  useEffect(() => {
    setShowQuoted(isFirstInThread);
  }, [message.id, isFirstInThread]);

  const sanitized = useMemo(() => {
    if (!message.html_body) return null;
    return sanitizeEmailHtml(message.html_body, allowExternalImages);
  }, [message.html_body, allowExternalImages]);

  const plainSplit = useMemo(() => {
    if (sanitized) return null;
    return splitPlainTextQuote(message.text_body || "");
  }, [sanitized, message.text_body]);

  const hasQuoted = sanitized
    ? sanitized.quotedHtml.length > 0
    : Boolean(plainSplit?.quoted);

  const handleDownloadAttachment = async (att: AttachmentRecord) => {
    const url = `/api/v1/attachments/${encodeURIComponent(att.id)}`;
    if (import.meta.env.DEV) {
      await downloadWithAuth(url, att.filename || "attachment");
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <article className="rounded-xl border border-neutral-800/90 bg-neutral-900/50 p-4 space-y-3">
      {/* Message header */}
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-neutral-800/70 pb-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-neutral-100">
              {message.from_name || message.from_address}
            </span>
            {message.from_name && (
              <span className="text-xs text-neutral-500">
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
          <div className="text-xs text-neutral-500 space-x-2">
            {toList.length > 0 && <span>To: {toList.join(", ")}</span>}
            {ccList.length > 0 && <span>Cc: {ccList.join(", ")}</span>}
          </div>
        </div>
        <time className="shrink-0 text-xs text-neutral-500 tabular-nums">
          {formatTimestamp(message.received_at)}
        </time>
      </div>

      {/* External images blocked banner */}
      {sanitized && sanitized.blockedImagesCount > 0 && !allowExternalImages && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-neutral-800 bg-neutral-950/80 px-3 py-2 text-xs text-neutral-400">
          <span className="flex items-center gap-2">
            <ImageIcon className="h-3.5 w-3.5 text-neutral-500" />
            {sanitized.blockedImagesCount} external{" "}
            {sanitized.blockedImagesCount === 1 ? "image" : "images"} hidden for
            privacy.
          </span>
          <button
            type="button"
            onClick={onAllowExternalImages}
            className="font-medium text-cf-orange hover:text-cf-orange-light cursor-pointer"
          >
            Show external images
          </button>
        </div>
      )}

      {/* Body */}
      {sanitized ? (
        <div className="space-y-2.5">
          <div
            className="email-prose"
            dangerouslySetInnerHTML={{ __html: sanitized.html }}
          />
          {hasQuoted && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowQuoted((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-md border border-neutral-800 bg-neutral-950/80 px-2 py-0.5 text-[11px] font-medium text-neutral-400 transition hover:border-neutral-700 hover:text-neutral-200 cursor-pointer"
                title={showQuoted ? "Hide quoted text" : "Show quoted text"}
              >
                <span className="tracking-widest leading-none">•••</span>
                <span>{showQuoted ? "Hide quoted text" : "Show quoted text"}</span>
              </button>
              {showQuoted && (
                <div
                  className="email-prose border-l-2 border-neutral-800 pl-3 opacity-80"
                  dangerouslySetInnerHTML={{ __html: sanitized.quotedHtml }}
                />
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-neutral-200">
            {(plainSplit?.body ?? message.text_body) || "(empty message)"}
          </pre>
          {hasQuoted && plainSplit?.quoted && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowQuoted((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-md border border-neutral-800 bg-neutral-950/80 px-2 py-0.5 text-[11px] font-medium text-neutral-400 transition hover:border-neutral-700 hover:text-neutral-200 cursor-pointer"
                title={showQuoted ? "Hide quoted text" : "Show quoted text"}
              >
                <span className="tracking-widest leading-none">•••</span>
                <span>{showQuoted ? "Hide quoted text" : "Show quoted text"}</span>
              </button>
              {showQuoted && (
                <pre className="whitespace-pre-wrap border-l-2 border-neutral-800 pl-3 font-sans text-xs leading-relaxed text-neutral-400">
                  {plainSplit.quoted}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      {/* Attachments */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-neutral-800/70 pt-3">
          {attachments.map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => void handleDownloadAttachment(att)}
              className="inline-flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-950/90 px-2.5 py-1.5 text-xs text-neutral-300 transition hover:border-neutral-700 hover:text-neutral-100 cursor-pointer"
            >
              <Paperclip className="h-3.5 w-3.5 text-neutral-500" />
              <span className="max-w-48 truncate font-medium">
                {att.filename}
              </span>
              <span className="text-[11px] text-neutral-500">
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
        <div className="h-7 w-1/2 animate-pulse rounded bg-neutral-900" />
        <div className="h-36 animate-pulse rounded-xl bg-neutral-900/70" />
        <div className="h-48 animate-pulse rounded-xl bg-neutral-900/70" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="hidden flex-1 flex-col items-center justify-center p-8 text-center md:flex">
        <div className="rounded-full bg-neutral-900 p-4 text-neutral-600 ring-1 ring-neutral-800">
          <Mail className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-sm font-medium text-neutral-300">
          Select a conversation
        </h2>
        <p className="mt-1 max-w-xs text-xs text-neutral-500">
          Use <kbd className="rounded bg-neutral-900 px-1 py-0.5 font-mono">j</kbd> /{" "}
          <kbd className="rounded bg-neutral-900 px-1 py-0.5 font-mono">k</kbd> to
          navigate and{" "}
          <kbd className="rounded bg-neutral-900 px-1 py-0.5 font-mono">Enter</kbd> to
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
    <section className="flex h-full flex-1 flex-col bg-neutral-950 min-w-0">
      {/* Top toolbar */}
      <header className="flex items-center justify-between gap-3 border-b border-neutral-800/90 px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            className="rounded-md p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 md:hidden cursor-pointer"
            aria-label="Back to thread list"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-neutral-100">
              {thread.subject || "(no subject)"}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-neutral-900 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-neutral-400">
                {thread.folder}
              </span>
              {labels.map((lbl) => (
                <span
                  key={lbl.id}
                  className="rounded-full border border-neutral-800 bg-neutral-900 px-2 py-0.5 text-[10px] text-neutral-300"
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
            className="rounded-md p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-amber-400 cursor-pointer"
            title="Star (s)"
          >
            <Star
              className={`h-4 w-4 ${isStarred ? "fill-amber-400 text-amber-400" : ""}`}
            />
          </button>
          <button
            type="button"
            onClick={onArchive}
            className="rounded-md p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
            title="Archive (e)"
          >
            <Archive className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onTrash}
            className="rounded-md p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-rose-400 cursor-pointer"
            title="Trash (#)"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onMarkUnread}
            className="rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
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
          <div className="rounded-xl border border-cf-orange/25 bg-cf-orange/[0.06]">
            <button
              type="button"
              onClick={() => setAiExpanded((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left cursor-pointer"
            >
              <span className="flex items-center gap-2 text-xs font-semibold text-cf-orange-light">
                <Sparkles className="h-3.5 w-3.5 text-cf-orange" />
                AI Summary & Action Items
              </span>
              {aiExpanded ? (
                <ChevronDown className="h-4 w-4 text-cf-orange" />
              ) : (
                <ChevronRight className="h-4 w-4 text-cf-orange" />
              )}
            </button>
            {aiExpanded && (
              <div className="border-t border-cf-orange/15 px-4 py-3 space-y-3 text-xs">
                {thread.ai_summary && (
                  <p className="leading-relaxed text-neutral-200">
                    {thread.ai_summary}
                  </p>
                )}
                {actionItems.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-cf-orange-light/85">
                      Action Items
                    </div>
                    <ul className="space-y-1">
                      {actionItems.map((item, idx) => (
                        <li
                          key={idx}
                          className="flex items-start gap-2 text-neutral-300"
                        >
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cf-orange" />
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
          {messages.map((msg, idx) => (
            <MessageCard
              key={msg.id}
              message={msg}
              attachments={attachmentsByMsg.get(msg.id) ?? []}
              isFirstInThread={idx === 0}
              allowExternalImages={Boolean(allowImagesByMsg[msg.id])}
              onAllowExternalImages={() =>
                setAllowImagesByMsg((prev) => ({ ...prev, [msg.id]: true }))
              }
            />
          ))}
        </div>
      </div>

      {/* Inline reply box */}
      <div className="border-t border-neutral-800/90 bg-neutral-950 p-3 sm:p-4">
        {replyError && (
          <div className="mb-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300">
            {replyError}
          </div>
        )}
        <div className="rounded-xl border border-neutral-800 bg-neutral-900/70 focus-within:border-cf-orange/60 focus-within:ring-1 focus-within:ring-cf-orange/30">
          <div className="flex items-center justify-between border-b border-neutral-800/70 px-3 py-1.5 text-[11px] text-neutral-500">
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
            className="w-full resize-none bg-transparent px-3 py-2 text-sm text-neutral-100 placeholder-neutral-500 outline-none"
          />
          <div className="flex items-center justify-end gap-2 border-t border-neutral-800/70 px-3 py-2">
            <button
              type="button"
              disabled={!replyText.trim() || isSavingDraft || isSendingReply}
              onClick={() => void handleSaveDraft()}
              className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-300 transition hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
            >
              {isSavingDraft ? "Saving…" : "Save Draft"}
            </button>
            <button
              type="button"
              disabled={!replyText.trim() || isSendingReply}
              onClick={() => void handleSend()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cf-orange px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-cf-orange-hover active:bg-cf-orange-dark disabled:opacity-40 cursor-pointer"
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
