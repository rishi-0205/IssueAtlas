import { useCallback, useEffect, useState } from "react";
import { useAgent } from "agents/react";
import { useAgentChat } from "@cloudflare/ai-chat/react";
import { AlertCircle, Compass, RefreshCw } from "lucide-react";
import type { IssueAtlasAgent } from "./agent";
import { ChatPanel } from "./components/ChatPanel";
import { InvestigationView } from "./components/InvestigationView";
import { RepoPanel } from "./components/RepoPanel";
import { WorkflowProgress } from "./components/WorkflowProgress";
import type { InvestigationReport, IssueAtlasState } from "./schemas";

const SESSION_STORAGE_KEY = "issueatlas.sessionId";

const INITIAL_CLIENT_STATE: IssueAtlasState = {
  activeRepo: null,
  topIssues: [],
  workflowStatus: {
    status: "idle",
    step: 0,
    totalSteps: 5,
    label: "",
    detail: ""
  },
  activeReport: null,
  savedInvestigations: [],
  isLoadingRepo: false,
  lastError: null
};

function getOrCreateSessionId(): string {
  if (typeof window === "undefined") {
    return crypto.randomUUID();
  }
  const existing = window.localStorage.getItem(SESSION_STORAGE_KEY)?.trim();
  if (existing && /^[A-Za-z0-9._-]{1,128}$/.test(existing)) {
    return existing;
  }
  const created = crypto.randomUUID();
  window.localStorage.setItem(SESSION_STORAGE_KEY, created);
  return created;
}

export default function App() {
  const [sessionId, setSessionId] = useState<string>(() => getOrCreateSessionId());
  const [agentState, setAgentState] = useState<IssueAtlasState>(INITIAL_CLIENT_STATE);
  const [uiError, setUiError] = useState<string | null>(null);

  const agent = useAgent<IssueAtlasAgent, IssueAtlasState>({
    agent: "IssueAtlasAgent",
    name: sessionId,
    onStateUpdate: (nextState) => {
      if (nextState) {
        setAgentState(nextState);
      }
    }
  });

  const { messages, sendMessage, clearHistory, status, isStreaming } =
    useAgentChat({ agent });

  // Hydrate initial saved investigations via URL-query-param HTTP GET endpoint (?agent=<sessionId>)
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ agent: sessionId });
    fetch(`/api/investigations?${params.toString()}`)
      .then((res) =>
        res.ok
          ? (res.json() as Promise<{ investigations?: InvestigationReport[] }>)
          : null
      )
      .then((data) => {
        if (cancelled || !data?.investigations || data.investigations.length === 0) {
          return;
        }
        setAgentState((prev) => {
          if (prev.savedInvestigations.length > 0) return prev;
          return {
            ...prev,
            savedInvestigations: data.investigations!.map((inv) => ({
              id: `${inv.repo}#${inv.issue_number}`,
              repo: inv.repo,
              issue_number: inv.issue_number,
              issue_title: inv.issue_title,
              used_fallback: inv.used_past_issue_fallback,
              updated_at: inv.created_at ?? Date.now()
            })),
            activeReport: prev.activeReport ?? data.investigations![0]
          };
        });
      })
      .catch(() => {
        // WebSocket state sync will populate state cleanly when connected.
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const handleLoadRepo = useCallback(
    async (repoInput: string) => {
      setUiError(null);
      try {
        await agent.stub.loadRepo(repoInput);
      } catch (err) {
        setUiError(
          err instanceof Error ? err.message : "Failed to load repository."
        );
      }
    },
    [agent]
  );

  const handleSelectIssue = useCallback(
    async (repo: string, issueNumber: number) => {
      setUiError(null);
      try {
        await agent.stub.selectIssue(repo, issueNumber);
      } catch (err) {
        setUiError(
          err instanceof Error ? err.message : "Failed to launch investigation."
        );
      }
    },
    [agent]
  );

  const handleOpenSaved = useCallback(
    async (repo: string, issueNumber: number) => {
      setUiError(null);
      try {
        await agent.stub.openSavedInvestigation(repo, issueNumber);
      } catch (err) {
        setUiError(
          err instanceof Error ? err.message : "Failed to open saved report."
        );
      }
    },
    [agent]
  );

  const handleSendChat = useCallback(
    async (text: string) => {
      setUiError(null);
      await sendMessage({
        role: "user",
        parts: [{ type: "text", text }]
      });
    },
    [sendMessage]
  );

  const handleNewSession = () => {
    const nextId = crypto.randomUUID();
    window.localStorage.setItem(SESSION_STORAGE_KEY, nextId);
    setAgentState(INITIAL_CLIENT_STATE);
    setUiError(null);
    setSessionId(nextId);
  };

  const displayedError = uiError ?? agentState.lastError;
  const isRunningWorkflow = agentState.workflowStatus.status === "running";

  return (
    <div className="flex h-screen flex-col bg-slate-950 text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/95 px-5 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 ring-1 ring-amber-500/40">
            <Compass className="h-4 w-4 text-amber-400" />
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-slate-50">
              IssueAtlas
            </h1>
            <p className="text-[11px] text-slate-400">
              Cloudflare Agents SDK + Durable Workflows + Workers AI (Llama 3.3)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 ${
              agent.identified
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                : "border-slate-700 bg-slate-900 text-slate-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                agent.identified ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
              }`}
            />
            {agent.identified ? "Connected" : "Connecting"}
          </span>

          <span
            title={`Durable Object session ID: ${sessionId}`}
            className="hidden rounded border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-400 sm:inline-block"
          >
            session:{sessionId.slice(0, 8)}
          </span>

          <button
            type="button"
            onClick={handleNewSession}
            title="Start a fresh isolated agent session"
            className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-slate-600 hover:text-white"
          >
            <RefreshCw className="h-3 w-3" />
            New Session
          </button>
        </div>
      </header>

      {displayedError && (
        <div className="flex items-center gap-2 border-b border-rose-500/30 bg-rose-950/40 px-5 py-2 text-xs text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
          <span className="flex-1">{displayedError}</span>
          <button
            type="button"
            onClick={() => setUiError(null)}
            className="rounded px-2 py-0.5 text-rose-300 hover:bg-rose-900/50"
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
        <section className="flex min-h-0 flex-col border-b border-slate-800 lg:col-span-5 lg:border-b-0 lg:border-r">
          <RepoPanel
            activeRepo={agentState.activeRepo}
            topIssues={agentState.topIssues}
            savedInvestigations={agentState.savedInvestigations}
            activeIssueNumber={agentState.activeReport?.issue_number}
            isLoadingRepo={agentState.isLoadingRepo}
            isRunningWorkflow={isRunningWorkflow}
            onLoadRepo={handleLoadRepo}
            onSelectIssue={handleSelectIssue}
          />
          <ChatPanel
            messages={messages}
            status={status}
            isStreaming={isStreaming}
            onSendMessage={handleSendChat}
            onClearHistory={clearHistory}
          />
        </section>

        <section className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 lg:col-span-7 lg:p-5">
          <WorkflowProgress workflowStatus={agentState.workflowStatus} />
          <InvestigationView
            activeReport={agentState.activeReport}
            savedInvestigations={agentState.savedInvestigations}
            onOpenSaved={handleOpenSaved}
          />
        </section>
      </main>
    </div>
  );
}
