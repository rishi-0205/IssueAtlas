import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import type { WorkflowProgressState } from "../schemas";

const WORKFLOW_STEPS = [
  { step: 1, title: "Similar Issues" },
  { step: 2, title: "Candidate Files" },
  { step: 3, title: "Fetch Files" },
  { step: 4, title: "Llama Synthesis" },
  { step: 5, title: "Save & Sync" }
] as const;

interface WorkflowProgressProps {
  workflowStatus: WorkflowProgressState;
}

export function WorkflowProgress({ workflowStatus }: WorkflowProgressProps) {
  if (workflowStatus.status === "idle") {
    return null;
  }

  const isError = workflowStatus.status === "error";
  const isComplete = workflowStatus.status === "complete";
  const currentStep = workflowStatus.step;
  const pct = Math.min(
    100,
    Math.max(5, Math.round((currentStep / Math.max(1, workflowStatus.totalSteps)) * 100))
  );

  return (
    <div
      className={`rounded-xl border p-4 ${
        isError
          ? "border-rose-500/40 bg-rose-950/25"
          : isComplete
            ? "border-emerald-500/30 bg-emerald-950/20"
            : "border-amber-500/40 bg-slate-900/90"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {isError ? (
            <AlertTriangle className="h-4 w-4 text-rose-400" />
          ) : isComplete ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          ) : (
            <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
          )}
          <span className="text-sm font-semibold text-slate-100">
            {workflowStatus.repo && workflowStatus.issueNumber
              ? `${workflowStatus.repo}#${workflowStatus.issueNumber} — `
              : ""}
            {workflowStatus.label || "Investigating"}
          </span>
        </div>
        <span className="font-mono text-xs text-slate-400">
          Step {currentStep}/{workflowStatus.totalSteps}
        </span>
      </div>

      {workflowStatus.detail && (
        <p className="mt-1.5 text-xs text-slate-300">{workflowStatus.detail}</p>
      )}

      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full transition-all duration-300 ${
            isError
              ? "bg-rose-500"
              : isComplete
                ? "bg-emerald-500"
                : "bg-amber-400"
          }`}
          style={{ width: `${isComplete ? 100 : pct}%` }}
        />
      </div>

      <div className="mt-3 grid grid-cols-5 gap-1.5">
        {WORKFLOW_STEPS.map((item) => {
          const done = isComplete || currentStep > item.step;
          const active = !isComplete && !isError && currentStep === item.step;
          return (
            <div
              key={item.step}
              className={`rounded-md border px-2 py-1 text-center text-[11px] font-medium ${
                done
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : active
                    ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                    : "border-slate-800 bg-slate-950/60 text-slate-500"
              }`}
            >
              {item.step}. {item.title}
            </div>
          );
        })}
      </div>
    </div>
  );
}
