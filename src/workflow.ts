import {
  AgentWorkflow,
  type AgentWorkflowEvent,
  type AgentWorkflowStep
} from "agents/workflows";
import { createAI } from "agents/models/ai-sdk";
import { generateText } from "ai";
import type { z } from "zod";
import { LLAMA_MODEL_ID, type IssueAtlasAgent } from "./agent";
import {
  cleanSearchKeywords,
  fetchFileContent,
  fetchIssueComments,
  searchSimilarIssues,
  trimText,
  type GitHubFileContent
} from "./github";
import {
  CandidateFilesSchema,
  InvestigationReportSchema,
  extractJsonPayload,
  type CachedIssueRecord,
  type InvestigationReport,
  type SimilarIssueEntry,
  type WorkflowProgressState
} from "./schemas";

export interface InvestigationWorkflowParams {
  repo: string;
  issueNumber: number;
}

interface RankedSimilarIssue extends CachedIssueRecord {
  score: number;
  source: "cache" | "search" | "both";
}

function tokenizeForScore(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 3)
  );
}

function scoreSimilarity(
  targetTokens: Set<string>,
  targetLabels: Set<string>,
  candidate: CachedIssueRecord
): number {
  const candidateTokens = tokenizeForScore(`${candidate.title} ${candidate.body}`);
  let overlap = 0;
  for (const token of candidateTokens) {
    if (targetTokens.has(token)) overlap++;
  }
  let labelOverlap = 0;
  for (const label of candidate.labels) {
    if (targetLabels.has(label.toLowerCase())) labelOverlap += 2;
  }
  const closedBonus =
    candidate.state === "closed" && candidate.comments_count > 0 ? 1.5 : 0;
  return overlap + labelOverlap + closedBonus;
}

function fallbackPickCandidatePaths(
  targetText: string,
  treePaths: string[],
  limit = 5
): string[] {
  const tokens = tokenizeForScore(targetText);
  const scored = treePaths.map((filePath) => {
    const lower = filePath.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (lower.includes(token)) score += 3;
    }
    if (/\.(ts|tsx|js|jsx|py|rs|go|java|rb)$/.test(lower)) score += 1;
    if (/index\.|main\.|server\.|agent\.|core\./.test(lower)) score += 1;
    return { filePath, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.filePath);
}

async function generateValidatedJson<T>(
  ai: ReturnType<typeof createAI>,
  schema: z.ZodType<T>,
  system: string,
  prompt: string,
  label = "workflow"
): Promise<T> {
  let lastError = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const retrySection =
      attempt === 2
        ? `\n\nYour previous JSON response failed validation (${lastError}). Fix the JSON and conform strictly to the required schema. Output raw JSON only, without markdown code fences.`
        : "";

    const { text, finishReason } = await generateText({
      model: ai(LLAMA_MODEL_ID),
      system,
      prompt: `${prompt}${retrySection}`,
      maxOutputTokens: 2048
    });

    try {
      const rawJson = extractJsonPayload(text);
      const parsed = schema.safeParse(rawJson);
      if (parsed.success) {
        return parsed.data;
      }
      lastError = parsed.error.issues
        .slice(0, 6)
        .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
        .join("; ");
      console.error(
        `[IssueAtlas][${label}] Schema validation failed (attempt ${attempt}, finishReason=${String(finishReason)}): ${lastError} | tail=${JSON.stringify(text.slice(-200))}`
      );
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.error(
        `[IssueAtlas][${label}] JSON parsing failed (attempt ${attempt}, finishReason=${String(finishReason)}): ${lastError} | tail=${JSON.stringify(text.slice(-200))}`
      );
    }
  }

  throw new Error(`LLM JSON validation failed after retry: ${lastError}`);
}

export class IssueInvestigationWorkflow extends AgentWorkflow<
  IssueAtlasAgent,
  InvestigationWorkflowParams,
  WorkflowProgressState,
  Env
> {
  async run(
    event: AgentWorkflowEvent<InvestigationWorkflowParams>,
    step: AgentWorkflowStep
  ): Promise<InvestigationReport> {
    const { repo, issueNumber } = event.payload;
    const token =
      typeof this.env.GITHUB_TOKEN === "string" &&
      this.env.GITHUB_TOKEN.trim().length > 0
        ? this.env.GITHUB_TOKEN.trim()
        : undefined;

    // Step 1: Combine SQLite cache + GitHub Search Issues API (open & closed), deduplicate, cache, and fetch closed comments.
    await this.reportProgress({
      status: "running",
      step: 1,
      totalSteps: 5,
      label: "Searching similar issues",
      detail: `Checking SQLite cache and GitHub open/closed history for ${repo}#${issueNumber}...`,
      repo,
      issueNumber,
      workflowId: this.workflowId
    });

    const step1Result = await step.do("step-1-similar-issues", async () => {
      const ctx = await this.agent.getInvestigationContext(repo, issueNumber);
      const keywords = cleanSearchKeywords(
        [ctx.targetIssue.title, ctx.targetIssue.body],
        5
      );

      let searchMatches: CachedIssueRecord[] = [];
      let searchFallbackNote: string | null = null;

      try {
        const rawSearch = await searchSimilarIssues(
          ctx.owner,
          ctx.repoName,
          keywords,
          ctx.targetIssue.labels,
          issueNumber,
          token
        );
        searchMatches = rawSearch.map((item) => ({
          repo,
          ...item,
          comments_excerpt: null
        }));
      } catch (err) {
        searchFallbackNote =
          err instanceof Error
            ? `GitHub /search/issues fallback to SQLite cache: ${err.message}`
            : "GitHub /search/issues unavailable; fell back to SQLite cache.";
      }

      // Deduplicate across SQLite cache and live GitHub search results by issue number.
      const mergedMap = new Map<number, { record: CachedIssueRecord; source: "cache" | "search" | "both" }>();
      for (const cached of ctx.cachedIssues) {
        if (cached.number === issueNumber) continue;
        mergedMap.set(cached.number, { record: cached, source: "cache" });
      }
      for (const found of searchMatches) {
        if (found.number === issueNumber) continue;
        const existing = mergedMap.get(found.number);
        if (existing) {
          mergedMap.set(found.number, {
            record: {
              ...existing.record,
              ...found,
              comments_excerpt:
                existing.record.comments_excerpt ?? found.comments_excerpt ?? null
            },
            source: "both"
          });
        } else {
          mergedMap.set(found.number, { record: found, source: "search" });
        }
      }

      if (searchMatches.length > 0) {
        await this.agent.cacheIssues(repo, searchMatches);
      }

      const targetTokens = tokenizeForScore(
        `${ctx.targetIssue.title} ${ctx.targetIssue.body}`
      );
      const targetLabels = new Set(
        ctx.targetIssue.labels.map((l) => l.toLowerCase())
      );

      const ranked: RankedSimilarIssue[] = Array.from(mergedMap.values())
        .map(({ record, source }) => ({
          ...record,
          source,
          score: scoreSimilarity(targetTokens, targetLabels, record)
        }))
        .filter((item) => item.score > 0 || item.source !== "cache")
        .sort((a, b) => b.score - a.score)
        .slice(0, 12);

      // Fetch resolution comments for top 2–3 similar closed issues.
      const closedWithComments = ranked
        .filter((item) => item.state === "closed" && item.comments_count > 0)
        .slice(0, 3);

      const updatedWithComments: CachedIssueRecord[] = [];
      for (const closedIssue of closedWithComments) {
        if (closedIssue.comments_excerpt) continue;
        try {
          const comments = await fetchIssueComments(
            ctx.owner,
            ctx.repoName,
            closedIssue.number,
            token
          );
          if (comments.length > 0) {
            const excerpt = trimText(
              comments.map((c) => `@${c.author}: ${c.body}`).join("\n---\n"),
              1800
            );
            closedIssue.comments_excerpt = excerpt;
            updatedWithComments.push(closedIssue);
          }
        } catch {
          // Skip comment fetch error on individual issue so workflow remains resilient.
        }
      }

      if (updatedWithComments.length > 0) {
        await this.agent.cacheIssues(repo, updatedWithComments);
      }

      return {
        owner: ctx.owner,
        repoName: ctx.repoName,
        defaultBranch: ctx.defaultBranch,
        treePaths: ctx.treePaths,
        targetIssue: ctx.targetIssue,
        rankedSimilar: ranked,
        searchFallbackNote
      };
    });

    // Step 2: Select top 3-5 candidate file paths using Llama 3.3 + cached tree + similar issue clues.
    await this.reportProgress({
      status: "running",
      step: 2,
      totalSteps: 5,
      label: "Selecting candidate files",
      detail: `Inspecting ${step1Result.treePaths.length} code paths with Llama 3.3...`,
      repo,
      issueNumber,
      workflowId: this.workflowId
    });

    const candidatePaths = await step.do(
      "step-2-candidate-files",
      { retries: { limit: 1, delay: "5 seconds" } },
      async () => {
        const treeSet = new Set(step1Result.treePaths);
        const ai = createAI({ binding: this.env.AI });

        const cluesSummary = step1Result.rankedSimilar.slice(0, 5).map((s) => ({
          number: s.number,
          state: s.state,
          title: s.title,
          excerpt: trimText(s.body, 220),
          comments_excerpt: s.comments_excerpt
            ? trimText(s.comments_excerpt, 350)
            : null
        }));

        const prompt = [
          `Target issue in ${repo} (#${step1Result.targetIssue.number}):`,
          `Title: ${step1Result.targetIssue.title}`,
          `Labels: ${step1Result.targetIssue.labels.join(", ") || "none"}`,
          `Body:\n${trimText(step1Result.targetIssue.body, 800)}`,
          "",
          `Similar past issues (open and closed):\n${JSON.stringify(cluesSummary)}`,
          "",
          `Repository code paths (${step1Result.treePaths.length} capped paths):\n${step1Result.treePaths.join("\n")}`,
          "",
          `Pick 3 to 5 exact file paths from the repository code paths above where this bug or feature most likely originates.`,
          `Keep reasoning concise (1-2 sentences).`,
          `Output raw JSON ONLY with NO markdown fences (no \`\`\`json): {"candidate_paths": string[], "reasoning": string}.`,
          `Every path MUST exist verbatim in the repository code paths list.`
        ].join("\n");

        try {
          const picked = await generateValidatedJson(
            ai,
            CandidateFilesSchema,
            "You are a senior software architect locating source files for a GitHub issue. Output raw JSON only without markdown fences.",
            prompt,
            "step-2-candidate-files"
          );

          const validPaths = picked.candidate_paths.filter((p) => treeSet.has(p));
          if (validPaths.length >= 2) {
            return Array.from(new Set(validPaths)).slice(0, 5);
          }

          const supplemental = fallbackPickCandidatePaths(
            `${step1Result.targetIssue.title} ${step1Result.targetIssue.body}`,
            step1Result.treePaths.filter((p) => !validPaths.includes(p)),
            5 - validPaths.length
          );
          return Array.from(new Set([...validPaths, ...supplemental])).slice(0, 5);
        } catch {
          return fallbackPickCandidatePaths(
            `${step1Result.targetIssue.title} ${step1Result.targetIssue.body}`,
            step1Result.treePaths,
            5
          );
        }
      }
    );

    // Step 3: Fetch those 3-5 raw files from GitHub, each truncated to ~4 KB.
    await this.reportProgress({
      status: "running",
      step: 3,
      totalSteps: 5,
      label: "Fetching source files",
      detail: `Downloading ${candidatePaths.length} files (truncated to 4 KB each)...`,
      repo,
      issueNumber,
      workflowId: this.workflowId
    });

    const fetchedFiles = await step.do("step-3-fetch-source-files", async () => {
      const settled = await Promise.allSettled(
        candidatePaths.map((filePath) =>
          fetchFileContent(
            step1Result.owner,
            step1Result.repoName,
            filePath,
            step1Result.defaultBranch,
            token
          )
        )
      );

      const files: GitHubFileContent[] = [];
      for (const item of settled) {
        if (item.status === "fulfilled") {
          files.push(item.value);
        }
      }
      return files;
    });

    // Step 4: Generate a Zod-validated InvestigationReport via Llama 3.3 (retry once if JSON validation fails).
    await this.reportProgress({
      status: "running",
      step: 4,
      totalSteps: 5,
      label: "Generating investigation report",
      detail: "Synthesizing root cause, origin citations, and fix plan...",
      repo,
      issueNumber,
      workflowId: this.workflowId
    });

    const report = await step.do(
      "step-4-generate-report",
      { retries: { limit: 1, delay: "5 seconds" } },
      async () => {
        const ai = createAI({ binding: this.env.AI });

        const topSimilarForPrompt = step1Result.rankedSimilar.slice(0, 5);
        const similarContext = topSimilarForPrompt.map((s) => ({
          number: s.number,
          title: s.title,
          state: s.state,
          url: s.url,
          body_excerpt: trimText(s.body, 250),
          comments_excerpt: s.comments_excerpt
            ? trimText(s.comments_excerpt, 400)
            : null
        }));

        const filesContext = fetchedFiles.map((f) => ({
          path: f.path,
          github_url: f.github_url,
          truncated: f.truncated,
          content: f.content
        }));

        const fallbackFileUrl = (filePath: string) => {
          const encoded = filePath
            .split("/")
            .filter(Boolean)
            .map((s) => encodeURIComponent(s))
            .join("/");
          return `https://github.com/${repo}/blob/${encodeURIComponent(step1Result.defaultBranch)}/${encoded}`;
        };

        const prompt = [
          `Generate a concise, grounded InvestigationReport JSON for ${repo}#${step1Result.targetIssue.number}.`,
          "",
          `TARGET ISSUE:`,
          `Number: ${step1Result.targetIssue.number}`,
          `Title: ${step1Result.targetIssue.title}`,
          `URL: ${step1Result.targetIssue.url}`,
          `Labels: ${step1Result.targetIssue.labels.join(", ") || "none"}`,
          `Body:\n${step1Result.targetIssue.body}`,
          "",
          `FETCHED SOURCE FILES (~4KB excerpts):`,
          JSON.stringify(filesContext),
          "",
          `TOP SIMILAR PAST ISSUES (max 5, open and closed with comments):`,
          JSON.stringify(similarContext),
          "",
          `REQUIRED JSON SCHEMA:`,
          `{`,
          `  "repo": "${repo}",`,
          `  "issue_number": ${step1Result.targetIssue.number},`,
          `  "issue_title": ${JSON.stringify(step1Result.targetIssue.title)},`,
          `  "issue_url": ${JSON.stringify(step1Result.targetIssue.url)},`,
          `  "root_cause_summary": string (2-3 crisp sentences max),`,
          `  "origin_files": [`,
          `    { "path": string, "github_url": string, "reason": string (2-3 sentences max), "cited_issue_numbers": number[] }`,
          `  ],`,
          `  "fix_plan": [`,
          `    { "step": number (1, 2, 3...), "details": string (2-3 sentences max), "cited_issue_numbers": number[] }`,
          `  ],`,
          `  "similar_issues": [`,
          `    { "number": number, "title": string, "state": "open"|"closed", "url": string, "used_for": "origin_clue"|"solution_idea"|"both"|"context_only", "how_it_was_solved": string | null }`,
          `  ],`,
          `  "used_past_issue_fallback": boolean`,
          `}`,
          "",
          `STRICT RULES:`,
          `- Keep every explanation concise (2-3 sentences max per field; 1-2 sentences for how_it_was_solved).`,
          `- Include at most 5 entries in similar_issues (covering the TOP SIMILAR PAST ISSUES above; set how_it_was_solved to null for open issues or when unknown).`,
          `- Cite past issue numbers in origin_files[].cited_issue_numbers when a past issue gave origin clues, and in fix_plan[].cited_issue_numbers when a solved issue inspired the fix.`,
          `- If NO past issues helped with origin or solution (or TOP SIMILAR PAST ISSUES is empty), set used_past_issue_fallback to true and ground analysis directly in the fetched source files.`,
          `- Output raw JSON ONLY starting with { and ending with }. Do NOT wrap output in markdown code fences (\`\`\`) or include any prose.`
        ].join("\n");

        const generated = await generateValidatedJson(
          ai,
          InvestigationReportSchema,
          "You are IssueAtlas, an expert codebase debugging assistant. Output raw JSON only with no markdown fences or surrounding text.",
          prompt,
          "step-4-generate-report"
        );

        // Normalize invariants: ensure exact target issue metadata, valid URLs, complete similar_issues list, and accurate fallback flag.
        const fetchedUrlMap = new Map(fetchedFiles.map((f) => [f.path, f.github_url]));
        const normalizedOriginFiles = generated.origin_files.map((f) => ({
          ...f,
          github_url: fetchedUrlMap.get(f.path) ?? f.github_url ?? fallbackFileUrl(f.path)
        }));

        const rankedByNumber = new Map(
          step1Result.rankedSimilar.map((s) => [s.number, s])
        );
        const similarByNumber = new Map<number, SimilarIssueEntry>();

        for (const entry of generated.similar_issues) {
          const known = rankedByNumber.get(entry.number);
          similarByNumber.set(entry.number, {
            number: entry.number,
            title: known?.title ?? entry.title,
            state: known?.state ?? entry.state,
            url: known?.url ?? entry.url,
            used_for: entry.used_for,
            how_it_was_solved:
              (known?.state ?? entry.state) === "open" ? null : entry.how_it_was_solved
          });
        }

        for (const ranked of step1Result.rankedSimilar) {
          if (!similarByNumber.has(ranked.number)) {
            similarByNumber.set(ranked.number, {
              number: ranked.number,
              title: ranked.title,
              state: ranked.state,
              url: ranked.url,
              used_for: "context_only",
              how_it_was_solved:
                ranked.state === "closed" && ranked.comments_excerpt
                  ? trimText(ranked.comments_excerpt, 180)
                  : null
            });
          }
        }

        const fullSimilarList = Array.from(similarByNumber.values());
        const hasUsefulPastIssue = fullSimilarList.some(
          (s) => s.used_for !== "context_only"
        );

        return InvestigationReportSchema.parse({
          ...generated,
          repo,
          issue_number: step1Result.targetIssue.number,
          issue_title: step1Result.targetIssue.title,
          issue_url: step1Result.targetIssue.url,
          origin_files: normalizedOriginFiles,
          similar_issues: fullSimilarList,
          used_past_issue_fallback:
            generated.used_past_issue_fallback || !hasUsefulPastIssue,
          created_at: Date.now()
        });
      }
    );

    // Step 5: Persist into IssueAtlasAgent SQLite investigations table and sync UI via setState().
    await this.reportProgress({
      status: "running",
      step: 5,
      totalSteps: 5,
      label: "Saving investigation",
      detail: `Saving report for ${repo}#${issueNumber} to SQLite...`,
      repo,
      issueNumber,
      workflowId: this.workflowId
    });

    await step.do("step-5-save-report", async () => {
      await this.agent.saveInvestigation(report);
    });

    return report;
  }
}
