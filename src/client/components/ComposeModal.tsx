import { useEffect, useState } from "react";
import { Send, X } from "lucide-react";
import type { DraftPayload, SendPayload } from "../rpc";

export interface ComposeModalProps {
  open: boolean;
  fromAddress: string;
  fromDisplayName?: string;
  domain: string;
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
  fromAddress,
  fromDisplayName,
  domain,
  isSending,
  isSavingDraft,
  onClose,
  onSend,
  onSaveDraft,
}: ComposeModalProps) {
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const from = fromAddress.trim();
  const fromLabel = fromDisplayName ? `${fromDisplayName} <${from}>` : from;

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
      <div className="flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-neutral-100">New Message</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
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

          <div className="divide-y divide-neutral-800/80 px-5 py-2 text-sm">
            {/* From (locked to active mailbox) */}
            <div className="flex items-center gap-3 py-2">
              <label
                htmlFor="compose-from"
                className="w-16 shrink-0 text-xs text-neutral-500"
              >
                From
              </label>
              <input
                id="compose-from"
                type="text"
                value={fromLabel}
                disabled
                readOnly
                className="w-full cursor-not-allowed bg-transparent text-sm text-neutral-500 outline-none select-none"
              />
            </div>

            {/* To */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-neutral-500">To</label>
              <input
                type="text"
                autoFocus
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder={`alice@${domain}, bob@${domain}`}
                className="w-full bg-transparent text-sm text-neutral-100 placeholder-neutral-600 outline-none"
              />
            </div>

            {/* Cc */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-neutral-500">Cc</label>
              <input
                type="text"
                value={cc}
                onChange={(e) => setCc(e.target.value)}
                placeholder="Optional"
                className="w-full bg-transparent text-sm text-neutral-100 placeholder-neutral-600 outline-none"
              />
            </div>

            {/* Subject */}
            <div className="flex items-center gap-3 py-2">
              <label className="w-16 shrink-0 text-xs text-neutral-500">
                Subject
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="w-full bg-transparent text-sm text-neutral-100 placeholder-neutral-600 outline-none"
              />
            </div>
          </div>

          {/* Body */}
          <div className="border-t border-neutral-800/80 px-5 py-3">
            <textarea
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write your message…"
              className="w-full resize-y bg-transparent text-sm leading-relaxed text-neutral-100 placeholder-neutral-600 outline-none"
            />
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-neutral-800 bg-neutral-900/40 px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-neutral-500 hover:text-neutral-300 cursor-pointer"
            >
              Discard
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSavingDraft || isSending}
                onClick={() => void handleSaveDraft()}
                className="rounded-lg border border-neutral-700 px-3.5 py-1.5 text-xs font-medium text-neutral-300 transition hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
              >
                {isSavingDraft ? "Saving…" : "Save Draft"}
              </button>
              <button
                type="submit"
                disabled={isSending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cf-orange px-4 py-1.5 text-xs font-medium text-white transition hover:bg-cf-orange-hover active:bg-cf-orange-dark disabled:opacity-40 cursor-pointer"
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
