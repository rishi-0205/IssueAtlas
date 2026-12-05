import {
  AlertCircle,
  CheckCircle2,
  Compass,
  ExternalLink,
  FileCode2,
  GitPullRequestClosed,
  History,
  Info,
  Wrench
} from "lucide-react";
import type {
  InvestigationReport,
  SavedInvestigationSummary,
  SimilarIssueUsage
} from "../schemas";

interface InvestigationViewProps {
  activeReport: InvestigationReport | null;
  savedInvestigations: SavedInvestigationSummary[];
  onOpenSaved: (repo: string, issueNumber: number) => Promise<void>;
}

const USAGE_BADGES: Record<
  SimilarIssueUsage,
  { label: string; className: string }
> = {
  origin_clue: {
    label: "Origin Clue",
    className: "border-sky-500/40 bg-sky-500/10 text-sky-300"
  },
  solution_idea: {
    label: "Solution Idea",
    className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
  },
  both: {
    label: "Origin + Solution",
    className: "border-amber-500/40 bg-amber-500/15 text-amber-200"
  },
  context_only: {
    label: "Context Only",
    className: "border-slate-700 bg-slate-800/80 text-slate-400"
  }
};

export function InvestigationView({
  activeReport,
  savedInvestigations,
  onOpenSaved
}: InvestigationViewProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      {savedInvestigations.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <History className="h-3.5 w-3.5 text-amber-400" />
            Saved Investigations ({savedInvestigations.length})
          </div>
          <div className="flex flex-wrap gap-1.5">
            {savedInvestigations.map((item) => {
              const isActive =
                activeReport?.repo === item.repo &&
                activeReport?.issue_number === item.issue_number;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void onOpenSaved(item.repo, item.issue_number)}
                  className={`inline-flex max-w-xs items-center gap-1.5 truncate rounded-md border px-2.5 py-1 text-xs transition ${
                    isActive
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                      : "border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-slate-600 hover:text-white"
                  }`}
                >
                  <span className="font-mono font-semibold">
                    {item.repo}#{item.issue_number}
                  </span>
                  <span className="truncate text-slate-400">
                    {item.issue_title}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!activeReport ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center">
          <Compass className="h-10 w-10 text-amber-400/80" />
          <h3 className="mt-3 text-base font-semibold text-slate-100">
            Select an issue to start Phase 2 investigation
          </h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-400">
            IssueAtlas will search open &amp; closed GitHub issue history, inspect past
            resolution comments, locate candidate origin files in the code tree, fetch ~4 KB
            file excerpts, and generate a cited fix plan.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4 pb-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="font-mono text-xs text-amber-400">
                  {activeReport.repo} #{activeReport.issue_number}
                </div>
                <h2 className="mt-0.5 text-lg font-semibold text-slate-50">
                  {activeReport.issue_title}
                </h2>
              </div>
              <a
                href={activeReport.issue_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500"
              >
                View on GitHub
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>

            {activeReport.used_past_issue_fallback && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <span className="font-semibold">
                    Direct Code Analysis Fallback:
                  </span>{" "}
                  No past open or closed issues provided actionable origin or solution clues,
                  so IssueAtlas analyzed the cached repository tree and fetched source files
                  directly.
                </div>
              </div>
            )}

            <div className="mt-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Root Cause Summary
              </h3>
              <p className="mt-1 text-sm leading-relaxed text-slate-200">
                {activeReport.root_cause_summary}
              </p>
            </div>
          </div>

          <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
            <div className="flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-sky-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Candidate Origin Files ({activeReport.origin_files.length})
              </h3>
            </div>
            <div className="mt-3 space-y-2.5">
              {activeReport.origin_files.map((file) => (
                <div
                  key={file.path}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a
                      href={file.github_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-sky-300 hover:text-sky-200"
                    >
                      {file.path}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    {file.cited_issue_numbers.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {file.cited_issue_numbers.map((num) => (
                          <span
                            key={num}
                            className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
                          >
                            Origin clue: #{num}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
                    {file.reason}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-emerald-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Step-by-Step Fix Plan
              </h3>
            </div>
            <ol className="mt-3 space-y-2.5">
              {activeReport.fix_plan.map((item) => (
                <li
                  key={item.step}
                  className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-emerald-300">
                      Step {item.step}
                    </span>
                    {item.cited_issue_numbers.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.cited_issue_numbers.map((num) => (
                          <span
                            key={num}
                            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                          >
                            Solution inspired by #{num}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-200">
                    {item.details}
                  </p>
                </li>
              ))}
            </ol>
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitPullRequestClosed className="h-4 w-4 text-amber-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Similar Past Issues Checked ({activeReport.similar_issues.length})
                </h3>
              </div>
              <span className="text-[11px] text-slate-500">
                Includes all open &amp; closed candidates reviewed
              </span>
            </div>

            {activeReport.similar_issues.length === 0 ? (
              <p className="mt-2.5 text-xs text-slate-400">
                No matching past issues were found in SQLite cache or GitHub history.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {activeReport.similar_issues.map((sim) => {
                  const usage = USAGE_BADGES[sim.used_for];
                  return (
                    <div
                      key={sim.number}
                      className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={sim.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-slate-100 hover:text-amber-300"
                          >
                            #{sim.number}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                              sim.state === "closed"
                                ? "bg-purple-500/15 text-purple-300"
                                : "bg-emerald-500/15 text-emerald-300"
                            }`}
                          >
                            {sim.state === "closed" ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : (
                              <AlertCircle className="h-3 w-3" />
                            )}
                            {sim.state}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${usage.className}`}
                          >
                            {usage.label}
                          </span>
                        </div>
                      </div>
                      <p className="mt-1 text-xs font-medium text-slate-200">
                        {sim.title}
                      </p>
                      {sim.how_it_was_solved && (
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                          <span className="font-medium text-slate-300">
                            Resolution:
                          </span>{" "}
                          {sim.how_it_was_solved}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
