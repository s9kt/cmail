import { useEffect, useState } from "react";
import { MailPlus, X } from "lucide-react";

export interface CreateMailboxModalProps {
  open: boolean;
  domain: string;
  isCreating: boolean;
  onClose: () => void;
  onCreate: (payload: { localPart: string; displayName?: string }) => Promise<void>;
}

export function CreateMailboxModal({
  open,
  domain,
  isCreating,
  onClose,
  onCreate,
}: CreateMailboxModalProps) {
  const [localPart, setLocalPart] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLocalPart("");
      setDisplayName("");
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedLocal = localPart.trim().toLowerCase();
    if (!trimmedLocal) {
      setError("Address is required.");
      return;
    }
    if (!/^[a-z0-9._-]+$/.test(trimmedLocal)) {
      setError("Use only letters, numbers, dots, hyphens, or underscores.");
      return;
    }

    try {
      await onCreate({
        localPart: trimmedLocal,
        displayName: displayName.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create mailbox");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex w-full max-w-md flex-col overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <MailPlus className="h-4 w-4 text-cf-orange" />
            <h2 className="text-sm font-semibold text-neutral-100">
              Create Mailbox
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
            aria-label="Close create mailbox modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col">
          <div className="space-y-4 px-5 py-4">
            {error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="new-mailbox-local"
                className="mb-1.5 block text-xs font-medium text-neutral-400"
              >
                Email Address
              </label>
              <div className="flex items-center overflow-hidden rounded-lg border border-neutral-800 bg-neutral-900/70 focus-within:border-cf-orange/70 focus-within:ring-1 focus-within:ring-cf-orange/40">
                <input
                  id="new-mailbox-local"
                  type="text"
                  autoFocus
                  required
                  value={localPart}
                  onChange={(e) => setLocalPart(e.target.value)}
                  placeholder="support"
                  className="min-w-0 flex-1 bg-transparent px-3 py-2 text-sm text-neutral-100 placeholder-neutral-600 outline-none"
                />
                <span className="shrink-0 border-l border-neutral-800 bg-neutral-900 px-3 py-2 font-mono text-xs text-neutral-400">
                  @{domain}
                </span>
              </div>
            </div>

            <div>
              <label
                htmlFor="new-mailbox-name"
                className="mb-1.5 block text-xs font-medium text-neutral-400"
              >
                Display Name (optional)
              </label>
              <input
                id="new-mailbox-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Support"
                className="w-full rounded-lg border border-neutral-800 bg-neutral-900/70 px-3 py-2 text-sm text-neutral-100 placeholder-neutral-600 outline-none focus:border-cf-orange/70 focus:ring-1 focus:ring-cf-orange/40"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-neutral-800 bg-neutral-900/40 px-5 py-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-neutral-700 px-3.5 py-1.5 text-xs font-medium text-neutral-300 transition hover:bg-neutral-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isCreating || !localPart.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cf-orange px-4 py-1.5 text-xs font-medium text-white transition hover:bg-cf-orange-hover active:bg-cf-orange-dark disabled:opacity-40 cursor-pointer"
            >
              <MailPlus className="h-3.5 w-3.5" />
              {isCreating ? "Creating…" : "Create Mailbox"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
