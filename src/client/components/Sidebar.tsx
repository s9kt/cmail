import { useEffect, useRef, useState, type MouseEvent } from "react";
import {
  Archive,
  Bot,
  Check,
  ChevronDown,
  Download,
  Inbox,
  KeyRound,
  LogOut,
  Mail,
  PenSquare,
  Plus,
  Send,
  ShieldAlert,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { BRAND } from "../../shared/brand";
import {
  downloadWithAuth,
  type Folder,
  type LabelRecord,
  type MailboxRecord,
  type RealtimeStatus,
} from "../rpc";

export type NavSection = "mail" | "approvals" | "tokens";

export interface SidebarProps {
  section: NavSection;
  activeFolder: Folder;
  activeLabel: string | null;
  unreadCounts: Record<Folder, number>;
  pendingApprovals: number;
  labels: LabelRecord[];
  realtimeStatus: RealtimeStatus;
  mailboxes: MailboxRecord[];
  activeMailbox?: MailboxRecord;
  userEmail?: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSelectMailbox: (mailboxId: string) => void;
  onOpenCreateMailbox: () => void;
  onSelectFolder: (folder: Folder) => void;
  onSelectLabel: (labelName: string) => void;
  onSelectSection: (section: NavSection) => void;
  onCompose: () => void;
}

const FOLDER_ITEMS: { id: Folder; label: string; icon: typeof Inbox }[] = [
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "sent", label: "Sent", icon: Send },
  { id: "archive", label: "Archive", icon: Archive },
  { id: "trash", label: "Trash", icon: Trash2 },
  { id: "spam", label: "Spam", icon: ShieldAlert },
];

export function Sidebar({
  section,
  activeFolder,
  activeLabel,
  unreadCounts,
  pendingApprovals,
  labels,
  realtimeStatus,
  mailboxes,
  activeMailbox,
  userEmail,
  mobileOpen,
  onCloseMobile,
  onSelectMailbox,
  onOpenCreateMailbox,
  onSelectFolder,
  onSelectLabel,
  onSelectSection,
  onCompose,
}: SidebarProps) {
  const [mailboxMenuOpen, setMailboxMenuOpen] = useState(false);
  const mailboxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!mailboxMenuOpen) return;
    const handleClickOutside = (e: globalThis.MouseEvent) => {
      if (
        mailboxMenuRef.current &&
        !mailboxMenuRef.current.contains(e.target as Node)
      ) {
        setMailboxMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMailboxMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [mailboxMenuOpen]);

  const currentAddress = activeMailbox?.address || userEmail || BRAND.name;
  const currentTitle = activeMailbox?.display_name || currentAddress;
  const currentSubtitle = activeMailbox?.display_name
    ? activeMailbox.address
    : BRAND.name;
  const handleExportMbox = async (e: MouseEvent<HTMLAnchorElement>) => {
    if (import.meta.env.DEV) {
      e.preventDefault();
      try {
        await downloadWithAuth("/api/v1/export/mbox", "cmail-export.mbox");
      } catch {
        // fallback to native link
        window.location.href = "/api/v1/export/mbox";
      }
    }
  };

  const statusColor =
    realtimeStatus === "connected"
      ? "bg-emerald-400"
      : realtimeStatus === "connecting"
        ? "bg-amber-400"
        : "bg-neutral-600";

  const content = (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-neutral-800/90 bg-neutral-950 select-none">
      {/* Mailbox switcher header */}
      <div
        ref={mailboxMenuRef}
        className="relative flex items-center justify-between gap-1 border-b border-neutral-800/80 px-2.5 py-2.5"
      >
        <button
          type="button"
          onClick={() => setMailboxMenuOpen((prev) => !prev)}
          aria-expanded={mailboxMenuOpen}
          aria-haspopup="listbox"
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition hover:bg-neutral-900 cursor-pointer"
        >
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cf-orange/15 text-cf-orange ring-1 ring-cf-orange/35">
            <Mail className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold tracking-tight text-neutral-100">
                {currentTitle}
              </span>
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusColor}`}
                title={`Realtime sync: ${realtimeStatus}`}
              />
            </div>
            <p className="truncate text-[11px] text-neutral-500">
              {currentSubtitle}
            </p>
          </div>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-neutral-500 transition ${
              mailboxMenuOpen ? "rotate-180 text-cf-orange" : ""
            }`}
          />
        </button>

        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-md p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 lg:hidden"
          aria-label="Close sidebar"
        >
          <X className="h-4 w-4" />
        </button>

        {mailboxMenuOpen && (
          <div
            role="listbox"
            className="absolute left-2.5 right-2.5 top-full z-30 mt-1 overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900 shadow-2xl"
          >
            <div className="px-2.5 pb-1 pt-2 text-[10px] font-medium uppercase tracking-wider text-neutral-500">
              Mailboxes
            </div>
            <div className="max-h-56 overflow-y-auto py-1">
              {mailboxes.length === 0 ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs text-neutral-300">
                  <span className="truncate">{currentAddress}</span>
                  <Check className="h-3.5 w-3.5 shrink-0 text-cf-orange" />
                </div>
              ) : (
                mailboxes.map((mb) => {
                  const isSelected = mb.id === activeMailbox?.id;
                  return (
                    <button
                      key={mb.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onSelectMailbox(mb.id);
                        setMailboxMenuOpen(false);
                        onCloseMobile();
                      }}
                      className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition cursor-pointer ${
                        isSelected
                          ? "bg-cf-orange/10 text-neutral-100"
                          : "text-neutral-300 hover:bg-neutral-800/80"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium">
                          {mb.display_name || mb.address}
                        </div>
                        {mb.display_name && (
                          <div className="truncate text-[11px] text-neutral-500">
                            {mb.address}
                          </div>
                        )}
                      </div>
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-cf-orange" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
            <div className="border-t border-neutral-800 p-1">
              <button
                type="button"
                onClick={() => {
                  setMailboxMenuOpen(false);
                  onCloseMobile();
                  onOpenCreateMailbox();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs font-medium text-cf-orange transition hover:bg-neutral-800 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Create new mailbox
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Compose */}
      <div className="p-3">
        <button
          type="button"
          onClick={() => {
            onCompose();
            onCloseMobile();
          }}
          className="flex w-full items-center justify-between rounded-lg bg-cf-orange px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-cf-orange-hover active:bg-cf-orange-dark cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <PenSquare className="h-4 w-4" />
            Compose
          </span>
          <kbd className="rounded bg-black/20 px-1.5 py-0.5 text-[10px] font-mono text-orange-50">
            c
          </kbd>
        </button>
      </div>

      {/* Scrollable navigation */}
      <nav className="flex-1 overflow-y-auto px-2 pb-4 space-y-5">
        {/* Folders */}
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-neutral-500">
            Mailboxes
          </div>
          {FOLDER_ITEMS.map(({ id, label, icon: Icon }) => {
            const isActive =
              section === "mail" && activeLabel === null && activeFolder === id;
            const unread = unreadCounts[id] ?? 0;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onSelectFolder(id);
                  onCloseMobile();
                }}
                className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition cursor-pointer ${
                  isActive
                    ? "bg-neutral-800/90 font-medium text-neutral-100"
                    : "text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${isActive ? "text-cf-orange" : "text-neutral-500"}`}
                  />
                  {label}
                </span>
                {unread > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
                      isActive
                        ? "bg-cf-orange/20 text-cf-orange-light"
                        : "bg-neutral-800 text-neutral-300"
                    }`}
                  >
                    {unread}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Agent Governance */}
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-neutral-500">
            Agents
          </div>
          <button
            type="button"
            onClick={() => {
              onSelectSection("approvals");
              onCloseMobile();
            }}
            className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition cursor-pointer ${
              section === "approvals"
                ? "bg-neutral-800/90 font-medium text-neutral-100"
                : "text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Bot
                className={`h-4 w-4 ${
                  section === "approvals" ? "text-amber-400" : "text-neutral-500"
                }`}
              />
              Approval Queue
            </span>
            {pendingApprovals > 0 && (
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-amber-300 ring-1 ring-amber-500/30">
                {pendingApprovals}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectSection("tokens");
              onCloseMobile();
            }}
            className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-sm transition cursor-pointer ${
              section === "tokens"
                ? "bg-neutral-800/90 font-medium text-neutral-100"
                : "text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <KeyRound
                className={`h-4 w-4 ${
                  section === "tokens" ? "text-cf-orange" : "text-neutral-500"
                }`}
              />
              Agents & Tokens
            </span>
          </button>
        </div>

        {/* Labels */}
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-neutral-500">
            Labels
          </div>
          {labels.length === 0 ? (
            <p className="px-2.5 py-1 text-xs text-neutral-600">No labels yet</p>
          ) : (
            labels.map((label) => {
              const isActive = section === "mail" && activeLabel === label.name;
              return (
                <button
                  key={label.id}
                  type="button"
                  onClick={() => {
                    onSelectLabel(label.name);
                    onCloseMobile();
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition cursor-pointer ${
                    isActive
                      ? "bg-neutral-800/90 font-medium text-neutral-100"
                      : "text-neutral-400 hover:bg-neutral-900 hover:text-neutral-200"
                  }`}
                >
                  <Tag
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: label.color || "#f38020" }}
                  />
                  <span className="truncate">{label.name}</span>
                </button>
              );
            })
          )}
        </div>
      </nav>

      {/* Footer: Export MBOX + Sign out + Shortcuts hint */}
      <div className="border-t border-neutral-800/80 p-2.5 space-y-1">
        <a
          href="/api/v1/export/mbox"
          download="cmail-export.mbox"
          onClick={handleExportMbox}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-neutral-400 transition hover:bg-neutral-900 hover:text-neutral-200"
        >
          <Download className="h-3.5 w-3.5 text-neutral-500" />
          Export MBOX
        </a>
        <a
          href="/cdn-cgi/access/logout"
          onClick={() => {
            try {
              window.localStorage.removeItem("cmail.activeMailboxId");
            } catch {
              // ignore storage errors
            }
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-neutral-400 transition hover:bg-neutral-900 hover:text-rose-300"
        >
          <LogOut className="h-3.5 w-3.5 text-neutral-500" />
          Sign out
        </a>
        <div className="flex items-center justify-between px-2.5 pt-0.5 text-[10px] text-neutral-600">
          <span>j/k nav · e archive · / search</span>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden lg:flex lg:h-full">{content}</div>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
