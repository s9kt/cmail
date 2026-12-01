import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Menu,
  Plus,
  Plug,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { ALL_SCOPES, type Scope } from "../../shared/types";
import { api, type CreateTokenResponse } from "../rpc";

export interface TokenManagerProps {
  domain: string;
  onOpenMobileSidebar: () => void;
  onNotify: (msg: string) => void;
}

interface TokenPreset {
  id: string;
  label: string;
  description: string;
  scopes: Scope[];
  recommended?: boolean;
}

const TOKEN_PRESETS: TokenPreset[] = [
  {
    id: "readonly",
    label: "Read-only Agent",
    description: "Search and read threads & messages. Cannot send or modify.",
    scopes: ["mail:read"],
  },
  {
    id: "draft-approval",
    label: "Draft & Approval Agent (Recommended)",
    description:
      "Read, label, draft, and queue outbound emails for human approval.",
    scopes: ["mail:read", "mail:label", "mail:draft", "mail:send:approval"],
    recommended: true,
  },
  {
    id: "direct-send",
    label: "Direct-Send Agent",
    description: "Full autonomous sending without waiting in the approval queue.",
    scopes: ["mail:read", "mail:label", "mail:draft", "mail:send:direct"],
  },
];

export function TokenManager({
  domain,
  onOpenMobileSidebar,
  onNotify,
}: TokenManagerProps) {
  const queryClient = useQueryClient();
  const mcpUrl = `${window.location.origin}/mcp`;

  const [copiedMcp, setCopiedMcp] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<Scope[]>(
    TOKEN_PRESETS[1].scopes,
  );
  const [allowedAddressesInput, setAllowedAddressesInput] = useState("");
  const [createdTokenModal, setCreatedTokenModal] =
    useState<CreateTokenResponse | null>(null);
  const [copiedRawToken, setCopiedRawToken] = useState(false);

  const tokensQuery = useQuery({
    queryKey: ["tokens"],
    queryFn: () => api.listTokens(),
  });

  const auditQuery = useQuery({
    queryKey: ["audit"],
    queryFn: () => api.listAudit(50, 0),
  });

  const createMutation = useMutation({
    mutationFn: api.createToken,
    onSuccess: (created) => {
      setCreatedTokenModal(created);
      setCopiedRawToken(false);
      setTokenName("");
      setAllowedAddressesInput("");
      void queryClient.invalidateQueries({ queryKey: ["tokens"] });
      void queryClient.invalidateQueries({ queryKey: ["audit"] });
      onNotify(`Token "${created.name}" created.`);
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.revokeToken(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["tokens"] });
      void queryClient.invalidateQueries({ queryKey: ["audit"] });
      onNotify("Token revoked.");
    },
  });

  const copyText = async (text: string, onDone: () => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone();
    } catch {
      // ignore clipboard errors
    }
  };

  const toggleScope = (scope: Scope) => {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  };

  const handleCreateToken = (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim() || selectedScopes.length === 0) return;
    const addresses = allowedAddressesInput
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    createMutation.mutate({
      name: tokenName.trim(),
      scopes: selectedScopes,
      allowedAddresses: addresses.length > 0 ? addresses : null,
    });
  };

  const tokens = tokensQuery.data?.tokens ?? [];
  const auditEntries = auditQuery.data?.entries ?? [];

  return (
    <div className="flex h-full flex-1 flex-col bg-neutral-950 min-w-0">
      <header className="flex items-center gap-2.5 border-b border-neutral-800/90 px-5 py-3.5">
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          className="rounded-md p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 lg:hidden"
          aria-label="Open menu"
        >
          <Menu className="h-4 w-4" />
        </button>
        <div>
          <h1 className="text-base font-semibold text-neutral-100">
            Agents &amp; Tokens
          </h1>
          <p className="text-xs text-neutral-500">
            Connect Claude or Cursor via OAuth 2.1 MCP, or issue scoped API tokens.
          </p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-5">
        <div className="mx-auto max-w-4xl space-y-6">
          {/* OAuth 2.1 MCP Server URL */}
          <section className="rounded-xl border border-neutral-800/90 bg-neutral-900/50 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Plug className="h-4 w-4 text-cf-orange" />
              <h2 className="text-sm font-semibold text-neutral-100">
                Remote MCP Server (OAuth 2.1)
              </h2>
            </div>
            <p className="text-xs text-neutral-400">
              Paste this URL into Claude Desktop, Claude Code, or Cursor to
              connect with per-scope OAuth 2.1 consent.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 font-mono text-xs text-cf-orange-light">
                {mcpUrl}
              </code>
              <button
                type="button"
                onClick={() =>
                  void copyText(mcpUrl, () => {
                    setCopiedMcp(true);
                    window.setTimeout(() => setCopiedMcp(false), 2000);
                  })
                }
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-3 py-2 text-xs font-medium text-neutral-100 transition hover:bg-neutral-700 cursor-pointer"
              >
                {copiedMcp ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy URL
                  </>
                )}
              </button>
            </div>
          </section>

          {/* Create Scoped Static Token */}
          <section className="rounded-xl border border-neutral-800/90 bg-neutral-900/50 p-5 space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-cf-orange" />
              <h2 className="text-sm font-semibold text-neutral-100">
                Create Scoped Static Token
              </h2>
            </div>

            {/* 3 Presets */}
            <div className="grid gap-2.5 sm:grid-cols-3">
              {TOKEN_PRESETS.map((preset) => {
                const isSelected =
                  preset.scopes.length === selectedScopes.length &&
                  preset.scopes.every((s) => selectedScopes.includes(s));
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setSelectedScopes([...preset.scopes])}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                      isSelected
                        ? "border-cf-orange/70 bg-cf-orange/10"
                        : "border-neutral-800 bg-neutral-950/60 hover:border-neutral-700"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-neutral-100">
                        {preset.label}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-neutral-400">
                      {preset.description}
                    </p>
                  </button>
                );
              })}
            </div>

            <form onSubmit={handleCreateToken} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-neutral-400">
                    Token Name
                  </label>
                  <input
                    type="text"
                    required
                    value={tokenName}
                    onChange={(e) => setTokenName(e.target.value)}
                    placeholder="e.g. Triage Bot"
                    className="w-full rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs text-neutral-100 placeholder-neutral-600 outline-none focus:border-cf-orange/70"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-neutral-400">
                    Allowed From Addresses (optional)
                  </label>
                  <input
                    type="text"
                    value={allowedAddressesInput}
                    onChange={(e) => setAllowedAddressesInput(e.target.value)}
                    placeholder={`support@${domain} (blank = all)`}
                    className="w-full rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs text-neutral-100 placeholder-neutral-600 outline-none focus:border-cf-orange/70"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs text-neutral-400">
                  Scopes
                </label>
                <div className="flex flex-wrap gap-2">
                  {ALL_SCOPES.map((scope) => {
                    const checked = selectedScopes.includes(scope);
                    return (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => toggleScope(scope)}
                        className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition cursor-pointer ${
                          checked
                            ? "border-cf-orange/60 bg-cf-orange/15 text-orange-200"
                            : "border-neutral-800 bg-neutral-950 text-neutral-500 hover:text-neutral-300"
                        }`}
                      >
                        {scope}
                      </button>
                    );
                  })}
                </div>
              </div>

              {createMutation.error && (
                <p className="text-xs text-rose-400">
                  {createMutation.error.message}
                </p>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={
                    createMutation.isPending ||
                    !tokenName.trim() ||
                    selectedScopes.length === 0
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cf-orange px-4 py-2 text-xs font-medium text-white transition hover:bg-cf-orange-hover active:bg-cf-orange-dark disabled:opacity-40 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {createMutation.isPending ? "Creating…" : "Create Token"}
                </button>
              </div>
            </form>
          </section>

          {/* Existing Tokens */}
          <section className="rounded-xl border border-neutral-800/90 bg-neutral-900/50 p-5 space-y-3">
            <h2 className="text-sm font-semibold text-neutral-100">
              API Tokens ({tokens.length})
            </h2>
            {tokensQuery.isLoading ? (
              <div className="h-24 animate-pulse rounded-lg bg-neutral-900" />
            ) : tokens.length === 0 ? (
              <p className="text-xs text-neutral-500">No static tokens issued yet.</p>
            ) : (
              <div className="divide-y divide-neutral-800/70 rounded-lg border border-neutral-800/80 bg-neutral-950/60">
                {tokens.map((tok) => {
                  const isRevoked = Boolean(tok.revoked_at);
                  return (
                    <div
                      key={tok.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-neutral-100">
                            {tok.name}
                          </span>
                          <code className="rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[11px] text-neutral-400">
                            {tok.token_prefix}…
                          </code>
                          {isRevoked && (
                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-300">
                              Revoked
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {tok.scopes.map((s) => (
                            <span
                              key={s}
                              className="rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400"
                            >
                              {s}
                            </span>
                          ))}
                        </div>
                        <p className="text-[11px] text-neutral-500">
                          Created {new Date(tok.created_at).toLocaleDateString()}
                          {tok.last_used_at
                            ? ` · Last used ${new Date(tok.last_used_at).toLocaleString()}`
                            : " · Never used"}
                        </p>
                      </div>
                      {!isRevoked && (
                        <button
                          type="button"
                          disabled={revokeMutation.isPending}
                          onClick={() => revokeMutation.mutate(tok.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 px-2.5 py-1.5 text-xs text-rose-300 transition hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Revoke
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recent Agent Audit Log */}
          <section className="rounded-xl border border-neutral-800/90 bg-neutral-900/50 p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-cf-orange" />
              <h2 className="text-sm font-semibold text-neutral-100">
                Recent Agent Audit Log
              </h2>
            </div>

            {auditQuery.isLoading ? (
              <div className="h-32 animate-pulse rounded-lg bg-neutral-900" />
            ) : auditEntries.length === 0 ? (
              <p className="text-xs text-neutral-500">No audit events recorded yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-neutral-800/80">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-neutral-800 bg-neutral-950/90 text-[11px] uppercase tracking-wider text-neutral-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">Time</th>
                      <th className="px-3 py-2 font-medium">Actor</th>
                      <th className="px-3 py-2 font-medium">Action</th>
                      <th className="px-3 py-2 font-medium">Target</th>
                      <th className="px-3 py-2 font-medium">Metadata</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-800/60 bg-neutral-950/40">
                    {auditEntries.map((entry) => (
                      <tr key={entry.id} className="hover:bg-neutral-900/60">
                        <td className="whitespace-nowrap px-3 py-2 text-neutral-400 tabular-nums">
                          {new Date(entry.created_at).toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <span className="rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] text-neutral-300">
                            {entry.actor_type}
                          </span>
                          {entry.actor_id && (
                            <span className="ml-1.5 text-neutral-500">
                              {entry.actor_id.slice(0, 12)}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-cf-orange-light">
                          {entry.action}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono text-neutral-400">
                          {entry.target_id ? entry.target_id.slice(0, 14) : "—"}
                        </td>
                        <td className="max-w-xs truncate px-3 py-2 font-mono text-[11px] text-neutral-500">
                          {entry.metadata_json}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* One-time Copy Token Modal */}
      {createdTokenModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-neutral-800 bg-neutral-950 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-neutral-100">
                Save your API token
              </h3>
              <button
                type="button"
                onClick={() => setCreatedTokenModal(null)}
                className="rounded-md p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Copy this token now. For security,{" "}
                <strong>it will never be shown again</strong>.
              </span>
            </div>

            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-2.5 font-mono text-xs text-emerald-300">
                {createdTokenModal.token}
              </code>
              <button
                type="button"
                onClick={() =>
                  void copyText(createdTokenModal.token, () => {
                    setCopiedRawToken(true);
                  })
                }
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cf-orange px-3 py-2.5 text-xs font-medium text-white hover:bg-cf-orange-hover active:bg-cf-orange-dark cursor-pointer"
              >
                {copiedRawToken ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setCreatedTokenModal(null)}
                className="rounded-lg border border-neutral-700 px-4 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-800 cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
