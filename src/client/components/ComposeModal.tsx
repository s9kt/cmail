import { useEffect, useState } from "react";
import { Send, X } from "lucide-react";
import type { DraftPayload, MailboxRecord, SendPayload } from "../rpc";

export interface ComposeModalProps {
  open: boolean;
  mailboxes: MailboxRecord[];
  defaultFrom: string;
  isSending: boolean;
  isSavingDraft: boolean;
  onClose: () => void;
  onSend: (payload: SendPayload) => Promise<void>;
  onSaveDraft: (payload: DraftPayload) => Promise<void>;
}

function parseEmails(raw: string): string[] {
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ComposeModal({
  open,
  mailboxes,
  defaultFrom,
  isSending,
  isSavingDraft,
  onClose,
  onSend,
  onSaveDraft,
}: ComposeModalProps) {
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setFrom((prev) => prev || defaultFrom);
      setError(null);
    }
  }, [open, defaultFrom]);

  if (!open) return null;

  const resetAndClose = () => {
    setTo("");
    setCc("");
    setSubject("");
    setBody("");
    setError(null);
    onClose();
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const toList = parseEmails(to);
    const ccList = parseEmails(cc);
    if (!from.trim()) {
      setError("From address is required.");
      return;
    }
    if (toList.length === 0) {
      setError("At least one recipient (To) is required.");
      return;
    }
    if (!subject.trim()) {
      setError("Subject is required.");
      return;
    }

    try {
      await onSend({
        from: from.trim(),
        to: toList,
        cc: ccList.length > 0 ? ccList : undefined,
        subject: subject.trim(),
        textBody: body,
      });
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send email");
    }
  };

  const handleSaveDraft = async () => {
    setError(null);
    if (!from.trim()) {
      setError("From address is required.");
      return;
    }
    const toList = parseEmails(to);
    const ccList = parseEmails(cc);
    try {
      await onSaveDraft({
        from: from.trim(),
        to: toList.length > 0 ? toList : undefined,
        cc: ccList.length > 0 ? ccList : undefined,
        subject: subject.trim() || undefined,
        textBody: body,
      });
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save draft");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-zinc-100">New Message</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
            aria-label="Close compose modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSend(e)} className="flex flex-col">
          {error && (
            <div className="mx-5 mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="divide-y divide-zinc-800/80 px-5 py-2 text-sm">
            {/* From */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-zinc-500">From</label>
              {mailboxes.length > 1 ? (
                <select
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  className="w-full bg-transparent text-sm text-zinc-100 outline-none"
                >
                  {mailboxes.map((mb) => (
                    <option
                      key={mb.id}
                      value={mb.address}
                      className="bg-zinc-900 text-zinc-100"
                    >
                      {mb.display_name
                        ? `${mb.display_name} <${mb.address}>`
                        : mb.address}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="email"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                  placeholder="me@example.com"
                  className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-600 outline-none"
                />
              )}
            </div>

            {/* To */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-zinc-500">To</label>
              <input
                type="text"
                autoFocus
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="alice@example.com, bob@example.com"
                className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-600 outline-none"
              />
            </div>

            {/* Cc */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-zinc-500">Cc</label>
              <input
                type="text"
                value={cc}
                onChange={(e) => setCc(e.target.value)}
                placeholder="Optional"
                className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-600 outline-none"
              />
            </div>

            {/* Subject */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-zinc-500">
                Subject
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="w-full bg-transparent text-sm text-zinc-100 placeholder-zinc-600 outline-none"
              />
            </div>
          </div>

          {/* Body */}
          <div className="border-t border-zinc-800/80 px-5 py-3">
            <textarea
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write your message…"
              className="w-full resize-y bg-transparent text-sm leading-relaxed text-zinc-100 placeholder-zinc-600 outline-none"
            />
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-900/40 px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-zinc-500 hover:text-zinc-300 cursor-pointer"
            >
              Discard
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSavingDraft || isSending}
                onClick={() => void handleSaveDraft()}
                className="rounded-lg border border-zinc-700 px-3.5 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                {isSavingDraft ? "Saving…" : "Save Draft"}
              </button>
              <button
                type="submit"
                disabled={isSending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                {isSending ? "Sending…" : "Send"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
