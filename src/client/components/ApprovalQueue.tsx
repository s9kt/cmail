import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  Check,
  Clock,
  Menu,
  MessageSquareText,
  Send,
  X,
} from "lucide-react";
import { api, type ApprovalRecord, type ApprovalStatus } from "../rpc";

export interface ApprovalQueueProps {
  onOpenMobileSidebar: () => void;
  onNotify: (msg: string) => void;
}

type FilterTab = "pending" | "approved" | "rejected" | "all";

function parseList(json: string): string[] {
  try {
    const arr = JSON.parse(json) as unknown;
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

function ApprovalCard({
  approval,
  onApprove,
  onReject,
  isActing,
}: {
  approval: ApprovalRecord;
  onApprove: (id: string, subject: string, textBody: string) => void;
  onReject: (id: string) => void;
  isActing: boolean;
}) {
  const [subject, setSubject] = useState(approval.subject);
  const [body, setBody] = useState(approval.text_body);
  const toList = parseList(approval.to_json);
  const ccList = parseList(approval.cc_json);
  const isPending = approval.status === "pending";

  const statusBadge: Record<ApprovalStatus, string> = {
    pending: "border-amber-500/30 bg-amber-500/15 text-amber-300",
    approved: "border-emerald-500/30 bg-emerald-500/15 text-emerald-300",
    rejected: "border-rose-500/30 bg-rose-500/15 text-rose-300",
  };

  return (
    <div className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-4 space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400 ring-1 ring-amber-500/25">
            <Bot className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-100">
                {approval.actor_name}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${statusBadge[approval.status]}`}
              >
                {approval.status}
              </span>
            </div>
            <p className="text-[11px] text-zinc-500">
              From {approval.from_address} ·{" "}
              {new Date(approval.created_at).toLocaleString()}
            </p>
          </div>
        </div>

        {approval.reviewed_at && (
          <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500">
            <Clock className="h-3 w-3" />
            Reviewed {new Date(approval.reviewed_at).toLocaleString()}
          </span>
        )}
      </div>

      {/* Rationale */}
      {approval.rationale && (
        <div className="flex items-start gap-2 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-300">
          <MessageSquareText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />
          <div>
            <span className="font-medium text-zinc-400">Agent rationale: </span>
            {approval.rationale}
          </div>
        </div>
      )}

      {/* Recipients */}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
        <div>
          <span className="text-zinc-500">To: </span>
          <span className="text-zinc-200">{toList.join(", ") || "—"}</span>
        </div>
        {ccList.length > 0 && (
          <div>
            <span className="text-zinc-500">Cc: </span>
            <span className="text-zinc-200">{ccList.join(", ")}</span>
          </div>
        )}
      </div>

      {/* Editable Subject & Body for pending; read-only for resolved */}
      <div className="space-y-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-zinc-500">
            Subject
          </label>
          {isPending ? (
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100 outline-none focus:border-indigo-500/70 focus:ring-1 focus:ring-indigo-500/40"
            />
          ) : (
            <div className="rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-3 py-1.5 text-sm text-zinc-200">
              {approval.subject}
            </div>
          )}
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-zinc-500">
            Message Body
          </label>
          {isPending ? (
            <textarea
              rows={5}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full resize-y rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm leading-relaxed text-zinc-100 outline-none focus:border-indigo-500/70 focus:ring-1 focus:ring-indigo-500/40"
            />
          ) : (
            <pre className="whitespace-pre-wrap rounded-lg border border-zinc-800/70 bg-zinc-950/50 px-3 py-2 font-sans text-sm leading-relaxed text-zinc-300">
              {approval.text_body}
            </pre>
          )}
        </div>
      </div>

      {/* Actions */}
      {isPending && (
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={isActing}
            onClick={() => onReject(approval.id)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-1.5 text-xs font-medium text-rose-300 transition hover:bg-rose-500/20 disabled:opacity-40 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
            Reject
          </button>
          <button
            type="button"
            disabled={isActing || !subject.trim()}
            onClick={() => onApprove(approval.id, subject.trim(), body)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            Approve &amp; Send
          </button>
        </div>
      )}
    </div>
  );
}

export function ApprovalQueue({
  onOpenMobileSidebar,
  onNotify,
}: ApprovalQueueProps) {
  const [filter, setFilter] = useState<FilterTab>("pending");
  const queryClient = useQueryClient();

  const approvalsQuery = useQuery({
    queryKey: ["approvals", filter],
    queryFn: () =>
      api.listApprovals(filter === "all" ? undefined : filter),
  });

  const approveMutation = useMutation({
    mutationFn: ({
      id,
      subject,
      textBody,
    }: {
      id: string;
      subject: string;
      textBody: string;
    }) => api.approveRequest(id, { subject, textBody }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
      void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["threads"] });
      void queryClient.invalidateQueries({ queryKey: ["audit"] });
      onNotify("Email approved and sent.");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (id: string) => api.rejectRequest(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
      void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      void queryClient.invalidateQueries({ queryKey: ["audit"] });
      onNotify("Send request rejected.");
    },
  });

  const approvals = approvalsQuery.data?.approvals ?? [];
  const isActing = approveMutation.isPending || rejectMutation.isPending;

  return (
    <div className="flex h-full flex-1 flex-col bg-zinc-950 min-w-0">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/90 px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileSidebar}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 lg:hidden"
            aria-label="Open menu"
          >
            <Menu className="h-4 w-4" />
          </button>
          <div>
            <h1 className="text-base font-semibold text-zinc-100">
              Approval Queue
            </h1>
            <p className="text-xs text-zinc-500">
              Review, edit, and approve outbound emails proposed by AI agents.
            </p>
          </div>
        </div>

        <div className="flex items-center rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
          {(["pending", "approved", "rejected", "all"] as FilterTab[]).map(
            (tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`rounded-md px-2.5 py-1 capitalize transition cursor-pointer ${
                  filter === tab
                    ? "bg-zinc-800 font-medium text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tab}
              </button>
            ),
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-3xl space-y-4">
          {(approveMutation.error || rejectMutation.error) && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {(approveMutation.error || rejectMutation.error)?.message}
            </div>
          )}

          {approvalsQuery.isLoading ? (
            <div className="space-y-3">
              <div className="h-44 animate-pulse rounded-xl bg-zinc-900/70" />
              <div className="h-44 animate-pulse rounded-xl bg-zinc-900/70" />
            </div>
          ) : approvals.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 py-16 text-center">
              <Check className="h-8 w-8 text-emerald-500/70" />
              <p className="mt-3 text-sm font-medium text-zinc-300">
                No {filter === "all" ? "" : filter} approval requests
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                When an agent with{" "}
                <code className="rounded bg-zinc-900 px-1 py-0.5 text-zinc-300">
                  mail:send:approval
                </code>{" "}
                proposes an email, it will appear here.
              </p>
            </div>
          ) : (
            approvals.map((item) => (
              <ApprovalCard
                key={item.id}
                approval={item}
                isActing={isActing}
                onApprove={(id, subject, textBody) =>
                  approveMutation.mutate({ id, subject, textBody })
                }
                onReject={(id) => rejectMutation.mutate(id)}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
