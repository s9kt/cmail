import { useEffect, useState, type RefObject } from "react";
import DOMPurify from "dompurify";
import {
  Archive,
  CheckSquare,
  MailOpen,
  Menu,
  Search,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { Folder, SearchResult, ThreadWithLabels } from "../rpc";

export interface ThreadListItem {
  id: string;
  subject: string;
  snippet: string;
  aiSummary: string | null;
  matchSnippetHtml?: string;
  fromAddress?: string;
  lastMessageAt: string;
  messageCount: number;
  unreadCount: number;
  isStarred: boolean;
  folder: Folder;
  labels: { id: string; name: string; color: string }[];
}

export interface ThreadListProps {
  title: string;
  threads: ThreadWithLabels[];
  searchResults: SearchResult[] | null;
  searchQuery: string;
  isLoading: boolean;
  selectedThreadId: string | null;
  highlightedIndex: number;
  selectedIds: Set<string>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSearchChange: (q: string) => void;
  onSelectThread: (threadId: string, index: number) => void;
  onToggleStar: (threadId: string, currentlyStarred: boolean) => void;
  onToggleSelect: (threadId: string) => void;
  onSelectAll: (ids: string[]) => void;
  onClearSelection: () => void;
  onBulkArchive: (ids: string[]) => void;
  onBulkTrash: (ids: string[]) => void;
  onBulkMarkRead: (ids: string[]) => void;
  onOpenMobileSidebar: () => void;
}

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "now";
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24 && date.getDate() === now.getDate()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "2-digit",
  });
}

export function ThreadList({
  title,
  threads,
  searchResults,
  searchQuery,
  isLoading,
  selectedThreadId,
  highlightedIndex,
  selectedIds,
  searchInputRef,
  onSearchChange,
  onSelectThread,
  onToggleStar,
  onToggleSelect,
  onSelectAll,
  onClearSelection,
  onBulkArchive,
  onBulkTrash,
  onBulkMarkRead,
  onOpenMobileSidebar,
}: ThreadListProps) {
  const [localSearch, setLocalSearch] = useState(searchQuery);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (localSearch !== searchQuery) {
        onSearchChange(localSearch);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [localSearch, searchQuery, onSearchChange]);

  const items: ThreadListItem[] =
    searchResults !== null
      ? searchResults.map((r) => ({
          id: r.thread_id,
          subject: r.subject || "(no subject)",
          snippet: r.thread_snippet,
          aiSummary: null,
          matchSnippetHtml: DOMPurify.sanitize(r.match_snippet, {
            ALLOWED_TAGS: ["mark"],
            ALLOWED_ATTR: [],
          }),
          fromAddress: r.from_address,
          lastMessageAt: r.last_message_at,
          messageCount: r.message_count,
          unreadCount: r.unread_count,
          isStarred: r.is_starred === 1,
          folder: r.folder,
          labels: [],
        }))
      : threads.map((t) => ({
          id: t.id,
          subject: t.subject || "(no subject)",
          snippet: t.snippet,
          aiSummary: t.ai_summary,
          lastMessageAt: t.last_message_at,
          messageCount: t.message_count,
          unreadCount: t.unread_count,
          isStarred: t.is_starred === 1,
          folder: t.folder,
          labels: t.labels,
        }));

  const selectedList = Array.from(selectedIds);
  const allSelected = items.length > 0 && items.every((i) => selectedIds.has(i.id));

  return (
    <section className="flex h-full w-full flex-col border-r border-neutral-800/90 bg-neutral-950/60 md:w-88 lg:w-96 shrink-0">
      {/* Header + Search */}
      <div className="border-b border-neutral-800/80 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onOpenMobileSidebar}
              className="rounded-md p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-sm font-semibold capitalize text-neutral-100">
              {searchResults !== null ? `Search: "${searchQuery}"` : title}
            </h1>
            <span className="text-xs text-neutral-500 tabular-nums">
              {items.length}
            </span>
          </div>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() =>
                allSelected
                  ? onClearSelection()
                  : onSelectAll(items.map((i) => i.id))
              }
              className="text-xs text-neutral-500 hover:text-neutral-300 cursor-pointer"
            >
              {allSelected ? "Clear" : "Select all"}
            </button>
          )}
        </div>

        {/* Search bar */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
          <input
            ref={searchInputRef}
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="Search mail (FTS5)…"
            className="w-full rounded-lg border border-neutral-800 bg-neutral-900/90 py-1.5 pl-8 pr-12 text-xs text-neutral-100 placeholder-neutral-500 outline-none transition focus:border-cf-orange/70 focus:ring-1 focus:ring-cf-orange/40"
          />
          {localSearch ? (
            <button
              type="button"
              onClick={() => {
                setLocalSearch("");
                onSearchChange("");
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-500 hover:text-neutral-300 cursor-pointer"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-neutral-800 bg-neutral-950 px-1.5 py-0.5 text-[10px] font-mono text-neutral-500">
              /
            </kbd>
          )}
        </div>

        {/* Bulk selection toolbar */}
        {selectedList.length > 0 && (
          <div className="flex items-center justify-between rounded-lg border border-cf-orange/35 bg-cf-orange/10 px-2.5 py-1.5 text-xs">
            <span className="font-medium text-orange-200 tabular-nums">
              {selectedList.length} selected
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onBulkArchive(selectedList)}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-neutral-200 hover:bg-neutral-800 cursor-pointer"
                title="Archive selected"
              >
                <Archive className="h-3.5 w-3.5" />
                Archive
              </button>
              <button
                type="button"
                onClick={() => onBulkMarkRead(selectedList)}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-neutral-200 hover:bg-neutral-800 cursor-pointer"
                title="Mark selected read"
              >
                <MailOpen className="h-3.5 w-3.5" />
                Read
              </button>
              <button
                type="button"
                onClick={() => onBulkTrash(selectedList)}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                title="Trash selected"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Trash
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Thread rows */}
      <div className="flex-1 overflow-y-auto divide-y divide-neutral-800/60">
        {isLoading ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="h-18 animate-pulse rounded-lg bg-neutral-900/70"
              />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
            <p className="text-sm font-medium text-neutral-400">
              {searchResults !== null
                ? "No matching messages"
                : "No conversations here"}
            </p>
            <p className="mt-1 text-xs text-neutral-600">
              {searchResults !== null
                ? "Try a different keyword or clear the search filter."
                : "Press c to compose a new message."}
            </p>
          </div>
        ) : (
          items.map((item, idx) => {
            const isSelected = selectedThreadId === item.id;
            const isHighlighted = highlightedIndex === idx;
            const isChecked = selectedIds.has(item.id);
            const isUnread = item.unreadCount > 0;

            return (
              <div
                key={`${item.id}-${idx}`}
                onClick={() => onSelectThread(item.id, idx)}
                className={`group relative flex cursor-pointer items-start gap-2.5 px-3 py-2.5 transition ${
                  isSelected
                    ? "bg-neutral-800/80"
                    : "hover:bg-neutral-900/70"
                } ${
                  isHighlighted
                    ? "ring-1 ring-inset ring-cf-orange/70"
                    : ""
                }`}
              >
                {/* Checkbox + Unread dot */}
                <div className="flex flex-col items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect(item.id);
                    }}
                    className="text-neutral-600 hover:text-neutral-300 cursor-pointer"
                    aria-label={isChecked ? "Deselect thread" : "Select thread"}
                  >
                    {isChecked ? (
                      <CheckSquare className="h-3.5 w-3.5 text-cf-orange" />
                    ) : (
                      <Square className="h-3.5 w-3.5 opacity-60 group-hover:opacity-100" />
                    )}
                  </button>
                  {isUnread && (
                    <span
                      className="h-2 w-2 rounded-full bg-cf-orange"
                      title="Unread"
                    />
                  )}
                </div>

                {/* Main content */}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`truncate text-xs ${
                        isUnread
                          ? "font-semibold text-neutral-100"
                          : "font-medium text-neutral-300"
                      }`}
                    >
                      {item.subject}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.messageCount > 1 && (
                        <span className="rounded bg-neutral-800 px-1 py-0.2 text-[10px] font-medium text-neutral-400 tabular-nums">
                          {item.messageCount}
                        </span>
                      )}
                      <span className="text-[11px] text-neutral-500 tabular-nums">
                        {formatRelativeTime(item.lastMessageAt)}
                      </span>
                    </div>
                  </div>

                  {item.fromAddress && (
                    <p className="truncate text-[11px] text-neutral-400">
                      {item.fromAddress}
                    </p>
                  )}

                  {/* AI summary snippet or FTS match snippet or plain snippet */}
                  {item.matchSnippetHtml ? (
                    <p
                      className="search-snippet line-clamp-2 text-xs text-neutral-400"
                      dangerouslySetInnerHTML={{ __html: item.matchSnippetHtml }}
                    />
                  ) : item.aiSummary ? (
                    <p className="line-clamp-2 text-xs text-neutral-400">
                      <Sparkles className="mr-1 inline h-3 w-3 text-cf-orange align-text-top" />
                      {item.aiSummary}
                    </p>
                  ) : (
                    <p className="line-clamp-2 text-xs text-neutral-500">
                      {item.snippet || "No preview available"}
                    </p>
                  )}

                  {/* Labels */}
                  {item.labels.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {item.labels.map((lbl) => (
                        <span
                          key={lbl.id}
                          className="rounded-full border border-neutral-700/80 bg-neutral-900 px-1.5 py-0.2 text-[10px] text-neutral-300"
                          style={{
                            borderColor: lbl.color
                              ? `${lbl.color}55`
                              : undefined,
                          }}
                        >
                          {lbl.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Star toggle */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleStar(item.id, item.isStarred);
                  }}
                  className="shrink-0 pt-0.5 text-neutral-600 transition hover:text-amber-400 cursor-pointer"
                  aria-label={item.isStarred ? "Unstar thread" : "Star thread"}
                >
                  <Star
                    className={`h-3.5 w-3.5 ${
                      item.isStarred
                        ? "fill-amber-400 text-amber-400"
                        : ""
                    }`}
                  />
                </button>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
