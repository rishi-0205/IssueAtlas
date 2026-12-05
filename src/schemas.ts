import { z } from "zod";

export const IssueDifficultySchema = z.enum(["easy", "medium", "hard"]);
export type IssueDifficulty = z.infer<typeof IssueDifficultySchema>;

export const Phase1IssueSummarySchema = z.object({
  number: z.number().int().positive(),
  title: z.string().min(1),
  url: z.string().url(),
  plain_english_summary: z.string().min(1),
  difficulty: IssueDifficultySchema,
  why_it_matters: z.string().min(1),
  labels: z.array(z.string()).default([]),
  comments_count: z.number().int().nonnegative().default(0)
});
export type Phase1IssueSummary = z.infer<typeof Phase1IssueSummarySchema>;

export const Phase1SummaryListSchema = z.object({
  issues: z.array(Phase1IssueSummarySchema).min(1).max(10)
});

export const OriginFileSchema = z.object({
  path: z.string().min(1),
  github_url: z.string().url(),
  reason: z.string().min(1),
  cited_issue_numbers: z.array(z.number().int().positive()).default([])
});
export type OriginFile = z.infer<typeof OriginFileSchema>;

export const FixStepSchema = z.object({
  step: z.number().int().positive(),
  details: z.string().min(1),
  cited_issue_numbers: z.array(z.number().int().positive()).default([])
});
export type FixStep = z.infer<typeof FixStepSchema>;

export const SimilarIssueUsageSchema = z.enum([
  "origin_clue",
  "solution_idea",
  "both",
  "context_only"
]);
export type SimilarIssueUsage = z.infer<typeof SimilarIssueUsageSchema>;

export const SimilarIssueEntrySchema = z.object({
  number: z.number().int().positive(),
  title: z.string().min(1),
  state: z.enum(["open", "closed"]),
  url: z.string().url(),
  used_for: SimilarIssueUsageSchema,
  how_it_was_solved: z.string().nullable()
});
export type SimilarIssueEntry = z.infer<typeof SimilarIssueEntrySchema>;

export const InvestigationReportSchema = z.object({
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  issue_number: z.number().int().positive(),
  issue_title: z.string().min(1),
  issue_url: z.string().url(),
  root_cause_summary: z.string().min(1),
  origin_files: z.array(OriginFileSchema).min(1).max(6),
  fix_plan: z.array(FixStepSchema).min(1).max(10),
  similar_issues: z.array(SimilarIssueEntrySchema),
  used_past_issue_fallback: z.boolean(),
  created_at: z.number().int().nonnegative().optional()
});
export type InvestigationReport = z.infer<typeof InvestigationReportSchema>;

export const CandidateFilesSchema = z.object({
  candidate_paths: z.array(z.string().min(1)).min(1).max(5),
  reasoning: z.string().min(1)
});
export type CandidateFiles = z.infer<typeof CandidateFilesSchema>;

export interface RepoMetaState {
  owner: string;
  repo: string;
  fullName: string;
  defaultBranch: string;
  description: string | null;
  stars: number;
  url: string;
  treePathsCount: number;
  treeTruncated: boolean;
  openIssuesCount: number;
  loadedAt: number;
}

export interface WorkflowProgressState {
  status: "idle" | "running" | "complete" | "error";
  step: number;
  totalSteps: number;
  label: string;
  detail: string;
  repo?: string;
  issueNumber?: number;
  workflowId?: string;
  error?: string;
}

export interface SavedInvestigationSummary {
  id: string;
  repo: string;
  issue_number: number;
  issue_title: string;
  used_fallback: boolean;
  updated_at: number;
}

export interface IssueAtlasState {
  activeRepo: RepoMetaState | null;
  topIssues: Phase1IssueSummary[];
  workflowStatus: WorkflowProgressState;
  activeReport: InvestigationReport | null;
  savedInvestigations: SavedInvestigationSummary[];
  isLoadingRepo: boolean;
  lastError: string | null;
}

export interface CachedIssueRecord {
  repo: string;
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
  body: string;
  labels: string[];
  comments_count: number;
  created_at: string;
  updated_at: string;
  comments_excerpt?: string | null;
}

/**
 * Extracts and parses the outermost JSON object or array from an LLM response,
 * stripping optional markdown fences or surrounding prose.
 */
export function extractJsonPayload(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Empty model output; expected JSON payload.");
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Fall through to balanced-bracket extraction.
  }

  const firstObj = candidate.indexOf("{");
  const firstArr = candidate.indexOf("[");
  let start = -1;
  if (firstObj !== -1 && firstArr !== -1) {
    start = Math.min(firstObj, firstArr);
  } else {
    start = Math.max(firstObj, firstArr);
  }

  if (start === -1) {
    throw new Error("No JSON object or array found in model output.");
  }

  const openChar = candidate[start];
  const closeChar = openChar === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        const slice = candidate.slice(start, i + 1);
        return JSON.parse(slice);
      }
    }
  }

  throw new Error("Unterminated JSON structure in model output.");
}
