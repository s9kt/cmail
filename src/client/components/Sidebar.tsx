import type { MouseEvent } from "react";
import {
  Archive,
  Bot,
  Download,
  Inbox,
  KeyRound,
  Mail,
  PenSquare,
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
  userEmail?: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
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
  userEmail,
  mobileOpen,
  onCloseMobile,
  onSelectFolder,
  onSelectLabel,
  onSelectSection,
  onCompose,
}: SidebarProps) {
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
        : "bg-zinc-600";

  const content = (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-zinc-800/90 bg-zinc-950 select-none">
      {/* Brand header */}
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400 ring-1 ring-indigo-500/30">
            <Mail className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-semibold tracking-tight text-zinc-100">
                {BRAND.name}
              </span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${statusColor}`}
                title={`Realtime sync: ${realtimeStatus}`}
              />
            </div>
            {userEmail && (
              <p className="truncate text-[11px] text-zinc-500">{userEmail}</p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 lg:hidden"
          aria-label="Close sidebar"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Compose */}
      <div className="p-3">
        <button
          type="button"
          onClick={() => {
            onCompose();
            onCloseMobile();
          }}
          className="flex w-full items-center justify-between rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500 active:bg-indigo-700 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <PenSquare className="h-4 w-4" />
            Compose
          </span>
          <kbd className="rounded bg-indigo-500/50 px-1.5 py-0.5 text-[10px] font-mono text-indigo-100">
            c
          </kbd>
        </button>
      </div>

      {/* Scrollable navigation */}
      <nav className="flex-1 overflow-y-auto px-2 pb-4 space-y-5">
        {/* Folders */}
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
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
                    ? "bg-zinc-800/90 font-medium text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${isActive ? "text-indigo-400" : "text-zinc-500"}`}
                  />
                  {label}
                </span>
                {unread > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${
                      isActive
                        ? "bg-indigo-500/20 text-indigo-300"
                        : "bg-zinc-800 text-zinc-300"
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
          <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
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
                ? "bg-zinc-800/90 font-medium text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Bot
                className={`h-4 w-4 ${
                  section === "approvals" ? "text-amber-400" : "text-zinc-500"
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
                ? "bg-zinc-800/90 font-medium text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <KeyRound
                className={`h-4 w-4 ${
                  section === "tokens" ? "text-indigo-400" : "text-zinc-500"
                }`}
              />
              Agents & Tokens
            </span>
          </button>
        </div>

        {/* Labels */}
        <div className="space-y-0.5">
          <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Labels
          </div>
          {labels.length === 0 ? (
            <p className="px-2.5 py-1 text-xs text-zinc-600">No labels yet</p>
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
                      ? "bg-zinc-800/90 font-medium text-zinc-100"
                      : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                  }`}
                >
                  <Tag
                    className="h-3.5 w-3.5 shrink-0"
                    style={{ color: label.color || "#818cf8" }}
                  />
                  <span className="truncate">{label.name}</span>
                </button>
              );
            })
          )}
        </div>
      </nav>

      {/* Footer: Export MBOX + Shortcuts hint */}
      <div className="border-t border-zinc-800/80 p-2.5 space-y-1.5">
        <a
          href="/api/v1/export/mbox"
          download="cmail-export.mbox"
          onClick={handleExportMbox}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-200"
        >
          <Download className="h-3.5 w-3.5 text-zinc-500" />
          Export MBOX
        </a>
        <div className="flex items-center justify-between px-2.5 text-[10px] text-zinc-600">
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
