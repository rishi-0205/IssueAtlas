import { useState, type FormEvent } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Loader2,
  MessageSquare,
  Star
} from "lucide-react";
import type {
  Phase1IssueSummary,
  RepoMetaState,
  SavedInvestigationSummary
} from "../schemas";

const DEMO_REPOS = [
  "cloudflare/agents",
  "fastapi/fastapi",
  "vitejs/vite"
] as const;

interface RepoPanelProps {
  activeRepo: RepoMetaState | null;
  topIssues: Phase1IssueSummary[];
  savedInvestigations: SavedInvestigationSummary[];
  activeIssueNumber?: number;
  isLoadingRepo: boolean;
  isRunningWorkflow: boolean;
  onLoadRepo: (repoInput: string) => Promise<void>;
  onSelectIssue: (repo: string, issueNumber: number) => Promise<void>;
}

const DIFFICULTY_STYLES: Record<Phase1IssueSummary["difficulty"], string> = {
  easy: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  medium: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  hard: "border-rose-500/30 bg-rose-500/10 text-rose-300"
};

export function RepoPanel({
  activeRepo,
  topIssues,
  savedInvestigations,
  activeIssueNumber,
  isLoadingRepo,
  isRunningWorkflow,
  onLoadRepo,
  onSelectIssue
}: RepoPanelProps) {
  const [repoInput, setRepoInput] = useState("https://github.com/cloudflare/agents");

  const savedSet = new Set(
    savedInvestigations.map((item) => `${item.repo}#${item.issue_number}`)
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!repoInput.trim() || isLoadingRepo) return;
    await onLoadRepo(repoInput.trim());
  };

  return (
    <div className="flex flex-col gap-3 border-b border-slate-800/80 p-4">
      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="text"
          value={repoInput}
          onChange={(e) => setRepoInput(e.target.value)}
          placeholder="https://github.com/owner/repo or owner/repo"
          aria-label="GitHub repository URL"
          className="min-w-0 flex-1 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/40"
        />
        <button
          type="submit"
          disabled={isLoadingRepo || !repoInput.trim()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isLoadingRepo ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading
            </>
          ) : (
            "Load Repo"
          )}
        </button>
      </form>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-slate-400">Samples:</span>
        {DEMO_REPOS.map((slug) => (
          <button
            key={slug}
            type="button"
            disabled={isLoadingRepo}
            onClick={() => {
              setRepoInput(`https://github.com/${slug}`);
              void onLoadRepo(slug);
            }}
            className={`rounded-md border px-2.5 py-1 text-xs font-mono transition disabled:opacity-50 ${
              activeRepo?.fullName === slug
                ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                : "border-slate-700/80 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-white"
            }`}
          >
            {slug}
          </button>
        ))}
      </div>

      {activeRepo && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <FolderGit2 className="h-4 w-4 text-amber-400" />
            <a
              href={activeRepo.url}
              target="_blank"
              rel="noreferrer"
              className="font-mono font-semibold text-slate-100 hover:text-amber-300"
            >
              {activeRepo.fullName}
            </a>
            <span className="inline-flex items-center gap-1 text-slate-400">
              <GitBranch className="h-3.5 w-3.5" />
              {activeRepo.defaultBranch}
            </span>
          </div>
          <div className="flex items-center gap-3 text-slate-400">
            <span className="inline-flex items-center gap-1">
              <Star className="h-3.5 w-3.5 text-amber-400" />
              {activeRepo.stars.toLocaleString()}
            </span>
            <span>{activeRepo.treePathsCount} paths cached</span>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Top Open Issues {topIssues.length > 0 ? `(${topIssues.length})` : ""}
          </h2>
          {topIssues.length > 0 && (
            <span className="text-[11px] text-slate-500">
              Click a card to launch 5-step investigation
            </span>
          )}
        </div>

        {isLoadingRepo && topIssues.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/50 p-4 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
            Fetching code tree, open issues, and generating plain-English summaries with Llama 3.3...
          </div>
        ) : topIssues.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-slate-900/30 p-4 text-xs text-slate-400">
            Load a repository above or click <span className="font-mono text-slate-200">cloudflare/agents</span> to browse summarized open issues.
          </div>
        ) : (
          <div className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
            {topIssues.map((issue) => {
              const repoName = activeRepo?.fullName ?? "";
              const isSelected = activeIssueNumber === issue.number;
              const isSaved = savedSet.has(`${repoName}#${issue.number}`);

              return (
                <div
                  key={issue.number}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (!repoName || isRunningWorkflow) return;
                    void onSelectIssue(repoName, issue.number);
                  }}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === " ") && repoName && !isRunningWorkflow) {
                      e.preventDefault();
                      void onSelectIssue(repoName, issue.number);
                    }
                  }}
                  className={`group rounded-lg border p-3 transition ${
                    isRunningWorkflow ? "cursor-wait opacity-80" : "cursor-pointer"
                  } ${
                    isSelected
                      ? "border-amber-500/70 bg-amber-500/10"
                      : "border-slate-800 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-900"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-xs font-semibold text-amber-400">
                        #{issue.number}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                          DIFFICULTY_STYLES[issue.difficulty]
                        }`}
                      >
                        {issue.difficulty}
                      </span>
                      {isSaved && (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Saved
                        </span>
                      )}
                    </div>
                    <a
                      href={issue.url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title="Open issue on GitHub"
                      className="text-slate-500 hover:text-slate-200"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>

                  <p className="mt-1 text-sm font-medium text-slate-100 group-hover:text-white">
                    {issue.title}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    {issue.plain_english_summary}
                  </p>
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    <span className="font-medium text-slate-300">Why it matters:</span>{" "}
                    {issue.why_it_matters}
                  </p>

                  <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <div className="flex flex-wrap items-center gap-1">
                      {issue.labels.slice(0, 3).map((label) => (
                        <span
                          key={label}
                          className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                        >
                          {label}
                        </span>
                      ))}
                      <span className="inline-flex items-center gap-1 pl-1">
                        <MessageSquare className="h-3 w-3" />
                        {issue.comments_count}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 font-medium text-amber-400 opacity-80 group-hover:opacity-100">
                      Investigate
                      <ArrowRight className="h-3 w-3" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
