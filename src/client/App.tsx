import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  inferInstanceDomain,
  useRealtimeSync,
  type DraftPayload,
  type Folder,
  type LabelRecord,
  type RealtimeEvent,
  type SendPayload,
  type ThreadPatch,
} from "./rpc";
import { useShortcuts } from "./hooks/useShortcuts";
import { Sidebar, type NavSection } from "./components/Sidebar";
import { ThreadList } from "./components/ThreadList";
import { ThreadView } from "./components/ThreadView";
import { ComposeModal } from "./components/ComposeModal";
import { CreateMailboxModal } from "./components/CreateMailboxModal";
import { ApprovalQueue } from "./components/ApprovalQueue";
import { TokenManager } from "./components/TokenManager";

function parseJsonStringArray(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function App() {
  const queryClient = useQueryClient();

  const [section, setSection] = useState<NavSection>("mail");
  const [activeFolder, setActiveFolder] = useState<Folder>("inbox");
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedMailboxId, setSelectedMailboxId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem("cmail.activeMailboxId");
    } catch {
      return null;
    }
  });
  const [composeOpen, setComposeOpen] = useState(false);
  const [createMailboxOpen, setCreateMailboxOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const replyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Queries
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => api.getMe(),
  });

  const mailboxesQuery = useQuery({
    queryKey: ["mailboxes", selectedMailboxId],
    queryFn: () => api.getMailboxes(selectedMailboxId ?? undefined),
  });

  const mailboxes = mailboxesQuery.data?.mailboxes ?? [];
  const activeMailbox =
    mailboxes.find((mb) => mb.id === selectedMailboxId) ?? mailboxes[0];

  useEffect(() => {
    if (
      selectedMailboxId &&
      mailboxes.length > 0 &&
      !mailboxes.some((mb) => mb.id === selectedMailboxId)
    ) {
      setSelectedMailboxId(mailboxes[0]?.id ?? null);
    }
  }, [selectedMailboxId, mailboxes]);

  const handleSelectMailbox = useCallback((mailboxId: string) => {
    setSelectedMailboxId(mailboxId);
    setSelectedThreadId(null);
    setSelectedIds(new Set());
    setHighlightedIndex(0);
    try {
      window.localStorage.setItem("cmail.activeMailboxId", mailboxId);
    } catch {
      // ignore storage errors
    }
  }, []);

  const instanceDomain =
    meQuery.data?.domain ||
    (activeMailbox?.address.includes("@")
      ? activeMailbox.address.split("@")[1]
      : undefined) ||
    inferInstanceDomain();
  const userEmail =
    meQuery.data?.auth.kind === "human"
      ? meQuery.data.auth.email
      : activeMailbox?.address ?? `me@${instanceDomain}`;
  const defaultFrom = activeMailbox?.address ?? userEmail;

  const trimmedSearch = searchQuery.trim();
  const isSearching = trimmedSearch.length > 0;

  const threadsQuery = useQuery({
    queryKey: ["threads", activeMailbox?.id ?? "all", activeFolder, activeLabel],
    queryFn: () =>
      api.listThreads({
        folder: activeLabel ? undefined : activeFolder,
        label: activeLabel ?? undefined,
        mailboxId: activeMailbox?.id,
        limit: 50,
      }),
    enabled: section === "mail" && !isSearching,
  });

  const searchQueryResult = useQuery({
    queryKey: ["search", trimmedSearch],
    queryFn: () => api.search(trimmedSearch, 30),
    enabled: section === "mail" && isSearching,
  });

  const threadDetailQuery = useQuery({
    queryKey: ["thread", selectedThreadId],
    queryFn: () => api.getThread(selectedThreadId!),
    enabled: section === "mail" && Boolean(selectedThreadId),
  });

  // Realtime WebSocket sync
  const handleRealtimeEvent = useCallback(
    (event: RealtimeEvent) => {
      if (event.type === "approval_requested") {
        notify(`Approval requested by ${event.actorName}: ${event.subject}`);
      } else if (event.type === "new_message") {
        notify("New message received");
      }
    },
    [notify],
  );

  const realtimeStatus = useRealtimeSync(activeMailbox?.id, handleRealtimeEvent);

  // Derived lists & labels
  const threads = threadsQuery.data?.threads ?? [];
  const searchResults = isSearching
    ? (searchQueryResult.data?.results ?? [])
    : null;

  const visibleThreadIds = useMemo(() => {
    if (searchResults !== null) {
      return searchResults.map((r) => r.thread_id);
    }
    return threads.map((t) => t.id);
  }, [searchResults, threads]);

  const allLabels = useMemo(() => {
    const map = new Map<string, LabelRecord>();
    for (const t of threads) {
      for (const lbl of t.labels) {
        if (!map.has(lbl.id)) map.set(lbl.id, lbl);
      }
    }
    if (threadDetailQuery.data) {
      for (const lbl of threadDetailQuery.data.labels) {
        if (!map.has(lbl.id)) map.set(lbl.id, lbl);
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [threads, threadDetailQuery.data]);

  // Clamp highlightedIndex when list changes
  useEffect(() => {
    if (visibleThreadIds.length === 0) {
      setHighlightedIndex(0);
    } else if (highlightedIndex >= visibleThreadIds.length) {
      setHighlightedIndex(visibleThreadIds.length - 1);
    }
  }, [visibleThreadIds.length, highlightedIndex]);

  // Mutations
  const updateThreadMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: ThreadPatch }) =>
      api.updateThread(id, patch),
    onSuccess: (updated) => {
      queryClient.setQueryData(["thread", updated.thread.id], updated);
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      if (isSearching) {
        void queryClient.invalidateQueries({ queryKey: ["search", trimmedSearch] });
      }
    },
  });

  const bulkUpdateMutation = useMutation({
    mutationFn: async ({ ids, patch }: { ids: string[]; patch: ThreadPatch }) => {
      await Promise.all(ids.map((id) => api.updateThread(id, patch)));
    },
    onSuccess: () => {
      setSelectedIds(new Set());
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      if (selectedThreadId) {
        void queryClient.invalidateQueries({ queryKey: ["thread", selectedThreadId] });
      }
    },
  });

  const sendMutation = useMutation({
    mutationFn: (payload: SendPayload) => api.sendEmail(payload),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      if (res.status === "sent") {
        void queryClient.invalidateQueries({ queryKey: ["thread", res.threadId] });
        notify("Message sent.");
      } else {
        void queryClient.invalidateQueries({ queryKey: ["approvals"] });
        notify("Message queued for approval.");
      }
    },
  });

  const draftMutation = useMutation({
    mutationFn: (payload: DraftPayload) => api.createDraft(payload),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["thread", res.threadId] });
      notify("Draft saved.");
    },
  });

  const createMailboxMutation = useMutation({
    mutationFn: (payload: { localPart: string; displayName?: string }) =>
      api.createMailbox(payload),
    onSuccess: (res) => {
      handleSelectMailbox(res.mailbox.id);
      void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      notify(`Created mailbox ${res.mailbox.address}.`);
    },
  });

  // Selection & thread actions
  const handleSelectThread = useCallback(
    (threadId: string, index: number) => {
      setSelectedThreadId(threadId);
      setHighlightedIndex(index);

      const matched = threads.find((t) => t.id === threadId);
      if (matched && matched.unread_count > 0) {
        updateThreadMutation.mutate({ id: threadId, patch: { isRead: true } });
      }
    },
    [threads, updateThreadMutation],
  );

  const getActiveThreadId = useCallback((): string | null => {
    if (selectedThreadId) return selectedThreadId;
    return visibleThreadIds[highlightedIndex] ?? null;
  }, [selectedThreadId, visibleThreadIds, highlightedIndex]);

  const handleArchiveThread = useCallback(
    (id: string | null) => {
      if (!id) return;
      updateThreadMutation.mutate(
        { id, patch: { folder: "archive" } },
        {
          onSuccess: () => {
            if (selectedThreadId === id && activeFolder !== "archive") {
              setSelectedThreadId(null);
            }
            notify("Conversation archived.");
          },
        },
      );
    },
    [updateThreadMutation, selectedThreadId, activeFolder, notify],
  );

  const handleTrashThread = useCallback(
    (id: string | null) => {
      if (!id) return;
      updateThreadMutation.mutate(
        { id, patch: { folder: "trash" } },
        {
          onSuccess: () => {
            if (selectedThreadId === id && activeFolder !== "trash") {
              setSelectedThreadId(null);
            }
            notify("Moved to Trash.");
          },
        },
      );
    },
    [updateThreadMutation, selectedThreadId, activeFolder, notify],
  );

  const handleToggleStar = useCallback(
    (id: string | null, currentlyStarred?: boolean) => {
      if (!id) return;
      let starred = currentlyStarred;
      if (starred === undefined) {
        const fromDetail =
          threadDetailQuery.data?.thread.id === id
            ? threadDetailQuery.data.thread.is_starred === 1
            : undefined;
        const fromList = threads.find((t) => t.id === id)?.is_starred === 1;
        starred = fromDetail ?? fromList ?? false;
      }
      updateThreadMutation.mutate({ id, patch: { isStarred: !starred } });
    },
    [threadDetailQuery.data, threads, updateThreadMutation],
  );

  const buildReplyPayload = useCallback(
    (body: string) => {
      const detail = threadDetailQuery.data;
      if (!detail) return null;
      const lastMsg = detail.messages[detail.messages.length - 1];
      const replyTo =
        lastMsg && lastMsg.from_address !== defaultFrom
          ? lastMsg.from_address
          : parseJsonStringArray(lastMsg?.to_json ?? "[]")[0] ?? defaultFrom;

      const rawSubject = detail.thread.subject || "(no subject)";
      const subject = /^re:/i.test(rawSubject) ? rawSubject : `Re: ${rawSubject}`;
      const refs = parseJsonStringArray(lastMsg?.references_json ?? "[]");
      if (lastMsg?.rfc_message_id && !refs.includes(lastMsg.rfc_message_id)) {
        refs.push(lastMsg.rfc_message_id);
      }

      return {
        from: defaultFrom,
        to: [replyTo],
        subject,
        textBody: body,
        threadId: detail.thread.id,
        inReplyTo: lastMsg?.rfc_message_id ?? null,
        references: refs.length > 0 ? refs : undefined,
      };
    },
    [threadDetailQuery.data, defaultFrom],
  );

  // Keyboard shortcuts
  useShortcuts({
    enabled: !composeOpen && !createMailboxOpen,
    onNextThread: () => {
      if (section !== "mail" || visibleThreadIds.length === 0) return;
      setHighlightedIndex((prev) =>
        Math.min(visibleThreadIds.length - 1, prev + 1),
      );
    },
    onPrevThread: () => {
      if (section !== "mail" || visibleThreadIds.length === 0) return;
      setHighlightedIndex((prev) => Math.max(0, prev - 1));
    },
    onOpenThread: () => {
      if (section !== "mail") return;
      const id = visibleThreadIds[highlightedIndex];
      if (id) handleSelectThread(id, highlightedIndex);
    },
    onArchive: () => {
      if (section !== "mail") return;
      handleArchiveThread(getActiveThreadId());
    },
    onTrash: () => {
      if (section !== "mail") return;
      handleTrashThread(getActiveThreadId());
    },
    onStar: () => {
      if (section !== "mail") return;
      handleToggleStar(getActiveThreadId());
    },
    onReply: () => {
      if (section !== "mail" || !selectedThreadId) return;
      replyTextareaRef.current?.focus();
    },
    onCompose: () => {
      setComposeOpen(true);
    },
    onFocusSearch: () => {
      setSection("mail");
      window.setTimeout(() => searchInputRef.current?.focus(), 0);
    },
    onGoInbox: () => {
      setSection("mail");
      setActiveFolder("inbox");
      setActiveLabel(null);
      setSearchQuery("");
      setSelectedIds(new Set());
    },
    onGoApprovals: () => {
      setSection("approvals");
    },
    onEscape: () => {
      if (createMailboxOpen) {
        setCreateMailboxOpen(false);
      } else if (composeOpen) {
        setComposeOpen(false);
      } else if (selectedIds.size > 0) {
        setSelectedIds(new Set());
      }
    },
  });

  const unreadCounts: Record<Folder, number> = mailboxesQuery.data
    ?.unreadCounts ?? {
    inbox: 0,
    sent: 0,
    archive: 0,
    trash: 0,
    spam: 0,
  };
  const pendingApprovals = mailboxesQuery.data?.pendingApprovals ?? 0;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-neutral-950 text-neutral-100">
      <Sidebar
        section={section}
        activeFolder={activeFolder}
        activeLabel={activeLabel}
        unreadCounts={unreadCounts}
        pendingApprovals={pendingApprovals}
        labels={allLabels}
        realtimeStatus={realtimeStatus}
        mailboxes={mailboxes}
        activeMailbox={activeMailbox}
        userEmail={userEmail}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectMailbox={handleSelectMailbox}
        onOpenCreateMailbox={() => setCreateMailboxOpen(true)}
        onSelectFolder={(folder) => {
          setSection("mail");
          setActiveFolder(folder);
          setActiveLabel(null);
          setSearchQuery("");
          setSelectedThreadId(null);
          setSelectedIds(new Set());
          setHighlightedIndex(0);
        }}
        onSelectLabel={(labelName) => {
          setSection("mail");
          setActiveLabel(labelName);
          setSearchQuery("");
          setSelectedThreadId(null);
          setSelectedIds(new Set());
          setHighlightedIndex(0);
        }}
        onSelectSection={(next) => {
          setSection(next);
        }}
        onCompose={() => setComposeOpen(true)}
      />

      {section === "mail" && (
        <main className="flex flex-1 min-w-0 overflow-hidden">
          {/* Thread list: hidden on mobile when a thread is open */}
          <div
            className={`${
              selectedThreadId ? "hidden md:flex" : "flex"
            } h-full w-full md:w-auto shrink-0`}
          >
            <ThreadList
              title={activeLabel ? `# ${activeLabel}` : activeFolder}
              threads={threads}
              searchResults={searchResults}
              searchQuery={searchQuery}
              isLoading={
                isSearching
                  ? searchQueryResult.isLoading
                  : threadsQuery.isLoading
              }
              selectedThreadId={selectedThreadId}
              highlightedIndex={highlightedIndex}
              selectedIds={selectedIds}
              searchInputRef={searchInputRef}
              onSearchChange={(q) => {
                setSearchQuery(q);
                setHighlightedIndex(0);
              }}
              onSelectThread={handleSelectThread}
              onToggleStar={(id, starred) => handleToggleStar(id, starred)}
              onToggleSelect={(id) => {
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                });
              }}
              onSelectAll={(ids) => setSelectedIds(new Set(ids))}
              onClearSelection={() => setSelectedIds(new Set())}
              onBulkArchive={(ids) => {
                bulkUpdateMutation.mutate(
                  { ids, patch: { folder: "archive" } },
                  { onSuccess: () => notify(`Archived ${ids.length} threads.`) },
                );
              }}
              onBulkTrash={(ids) => {
                bulkUpdateMutation.mutate(
                  { ids, patch: { folder: "trash" } },
                  {
                    onSuccess: () =>
                      notify(`Moved ${ids.length} threads to Trash.`),
                  },
                );
              }}
              onBulkMarkRead={(ids) => {
                bulkUpdateMutation.mutate(
                  { ids, patch: { isRead: true } },
                  {
                    onSuccess: () =>
                      notify(`Marked ${ids.length} threads as read.`),
                  },
                );
              }}
              onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
            />
          </div>

          {/* Thread detail pane */}
          <div
            className={`${
              selectedThreadId ? "flex" : "hidden md:flex"
            } h-full flex-1 min-w-0`}
          >
            <ThreadView
              detail={selectedThreadId ? (threadDetailQuery.data ?? null) : null}
              isLoading={Boolean(selectedThreadId) && threadDetailQuery.isLoading}
              defaultFromAddress={defaultFrom}
              replyTextareaRef={replyTextareaRef}
              isSendingReply={sendMutation.isPending}
              isSavingDraft={draftMutation.isPending}
              onBackMobile={() => setSelectedThreadId(null)}
              onArchive={() => handleArchiveThread(selectedThreadId)}
              onTrash={() => handleTrashThread(selectedThreadId)}
              onToggleStar={() => handleToggleStar(selectedThreadId)}
              onMarkUnread={() => {
                if (!selectedThreadId) return;
                updateThreadMutation.mutate(
                  { id: selectedThreadId, patch: { isRead: false } },
                  { onSuccess: () => notify("Marked as unread.") },
                );
              }}
              onNotSpam={() => {
                if (!selectedThreadId) return;
                updateThreadMutation.mutate(
                  {
                    id: selectedThreadId,
                    patch: { folder: "inbox", spamOverride: true },
                  },
                  { onSuccess: () => notify("Moved back to Inbox.") },
                );
              }}
              onSendReply={async (body) => {
                const payload = buildReplyPayload(body);
                if (!payload) return;
                await sendMutation.mutateAsync(payload);
              }}
              onSaveDraft={async (body) => {
                const payload = buildReplyPayload(body);
                if (!payload) return;
                await draftMutation.mutateAsync(payload);
              }}
            />
          </div>
        </main>
      )}

      {section === "approvals" && (
        <ApprovalQueue
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onNotify={notify}
        />
      )}

      {section === "tokens" && (
        <TokenManager
          domain={instanceDomain}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
          onNotify={notify}
        />
      )}

      <ComposeModal
        open={composeOpen}
        fromAddress={defaultFrom}
        fromDisplayName={activeMailbox?.display_name || undefined}
        domain={instanceDomain}
        isSending={sendMutation.isPending}
        isSavingDraft={draftMutation.isPending}
        onClose={() => setComposeOpen(false)}
        onSend={async (payload) => {
          await sendMutation.mutateAsync(payload);
        }}
        onSaveDraft={async (payload) => {
          await draftMutation.mutateAsync(payload);
        }}
      />

      <CreateMailboxModal
        open={createMailboxOpen}
        domain={instanceDomain}
        isCreating={createMailboxMutation.isPending}
        onClose={() => setCreateMailboxOpen(false)}
        onCreate={async (payload) => {
          await createMailboxMutation.mutateAsync(payload);
        }}
      />

      {/* Toast notification */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 rounded-lg border border-cf-orange/40 bg-neutral-900/95 px-3.5 py-2 text-xs font-medium text-neutral-100 shadow-lg backdrop-blur-sm">
          {toast}
        </div>
      )}
    </div>
  );
}
export default App;
