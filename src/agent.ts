import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { callable } from "agents";
import { createAI } from "agents/models/ai-sdk";
import {
  convertToModelMessages,
  generateText,
  stepCountIs,
  streamText,
  tool,
  type GenerateTextOnFinishCallback,
  type ToolSet
} from "ai";
import { z } from "zod";
import {
  fetchCodeTree,
  fetchOpenIssues,
  fetchRepoMeta,
  fetchSingleIssue,
  parseRepoUrl,
  trimText,
  type GitHubIssueItem
} from "./github";
import {
  InvestigationReportSchema,
  Phase1SummaryListSchema,
  extractJsonPayload,
  type CachedIssueRecord,
  type InvestigationReport,
  type IssueAtlasState,
  type Phase1IssueSummary,
  type RepoMetaState,
  type SavedInvestigationSummary,
  type WorkflowProgressState
} from "./schemas";

export const LLAMA_MODEL_ID = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

interface RepoRow {
  repo: string;
  owner: string;
  name: string;
  default_branch: string;
  description: string | null;
  stars: number;
  tree_json: string;
  tree_truncated: number;
  updated_at: number;
}

interface IssueRow {
  repo: string;
  number: number;
  title: string;
  state: string;
  url: string;
  body: string;
  labels_json: string;
  comments_count: number;
  created_at: string;
  updated_at: string;
  comments_excerpt: string | null;
  summary_json: string | null;
  cached_at: number;
}

interface InvestigationRow {
  id: string;
  repo: string;
  issue_number: number;
  issue_title: string;
  report_json: string;
  used_fallback: number;
  created_at: number;
  updated_at: number;
}

export interface InvestigationContextPayload {
  repo: string;
  owner: string;
  repoName: string;
  defaultBranch: string;
  treePaths: string[];
  targetIssue: CachedIssueRecord;
  cachedIssues: CachedIssueRecord[];
}

const IDLE_WORKFLOW_STATUS: WorkflowProgressState = {
  status: "idle",
  step: 0,
  totalSteps: 5,
  label: "",
  detail: ""
};

export class IssueAtlasAgent extends AIChatAgent<Env, IssueAtlasState> {
  initialState: IssueAtlasState = {
    activeRepo: null,
    topIssues: [],
    workflowStatus: IDLE_WORKFLOW_STATUS,
    activeReport: null,
    savedInvestigations: [],
    isLoadingRepo: false,
    lastError: null
  };

  private schemaReady = false;

  private ensureTables(): void {
    if (this.schemaReady) return;

    this.sql`CREATE TABLE IF NOT EXISTS repos (
      repo TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      name TEXT NOT NULL,
      default_branch TEXT NOT NULL,
      description TEXT,
      stars INTEGER NOT NULL DEFAULT 0,
      tree_json TEXT NOT NULL,
      tree_truncated INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )`;

    this.sql`CREATE TABLE IF NOT EXISTS issues (
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      url TEXT NOT NULL,
      body TEXT NOT NULL,
      labels_json TEXT NOT NULL,
      comments_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      comments_excerpt TEXT,
      summary_json TEXT,
      cached_at INTEGER NOT NULL,
      PRIMARY KEY (repo, number)
    )`;

    this.sql`CREATE TABLE IF NOT EXISTS investigations (
      id TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      issue_number INTEGER NOT NULL,
      issue_title TEXT NOT NULL,
      report_json TEXT NOT NULL,
      used_fallback INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`;

    this.sql`CREATE INDEX IF NOT EXISTS idx_issues_repo_updated
      ON issues (repo, updated_at DESC)`;

    this.sql`CREATE INDEX IF NOT EXISTS idx_investigations_repo_updated
      ON investigations (repo, updated_at DESC)`;

    this.schemaReady = true;
  }

  async onStart(): Promise<void> {
    this.ensureTables();
    const saved = this.queryInvestigationSummaries();
    if (saved.length !== this.state.savedInvestigations.length) {
      this.setState({
        ...this.state,
        savedInvestigations: saved
      });
    }
  }

  private getGitHubToken(): string | undefined {
    const token = this.env.GITHUB_TOKEN;
    return typeof token === "string" && token.trim().length > 0
      ? token.trim()
      : undefined;
  }

  private upsertRepoRow(
    meta: {
      fullName: string;
      owner: string;
      repo: string;
      defaultBranch: string;
      description: string | null;
      stars: number;
    },
    treePaths: string[],
    treeTruncated: boolean
  ): void {
    this.ensureTables();
    const now = Date.now();
    this.sql`INSERT INTO repos (
        repo, owner, name, default_branch, description, stars, tree_json, tree_truncated, updated_at
      ) VALUES (
        ${meta.fullName},
        ${meta.owner},
        ${meta.repo},
        ${meta.defaultBranch},
        ${meta.description ?? null},
        ${meta.stars},
        ${JSON.stringify(treePaths)},
        ${treeTruncated ? 1 : 0},
        ${now}
      )
      ON CONFLICT(repo) DO UPDATE SET
        owner = excluded.owner,
        name = excluded.name,
        default_branch = excluded.default_branch,
        description = excluded.description,
        stars = excluded.stars,
        tree_json = excluded.tree_json,
        tree_truncated = excluded.tree_truncated,
        updated_at = excluded.updated_at`;
  }

  private upsertIssuesRows(
    repo: string,
    items: Array<GitHubIssueItem | CachedIssueRecord>
  ): void {
    this.ensureTables();
    const now = Date.now();
    for (const item of items) {
      const commentsExcerpt =
        "comments_excerpt" in item ? item.comments_excerpt ?? null : null;
      this.sql`INSERT INTO issues (
          repo, number, title, state, url, body, labels_json, comments_count,
          created_at, updated_at, comments_excerpt, cached_at
        ) VALUES (
          ${repo},
          ${item.number},
          ${item.title},
          ${item.state},
          ${item.url},
          ${item.body},
          ${JSON.stringify(item.labels ?? [])},
          ${item.comments_count ?? 0},
          ${item.created_at},
          ${item.updated_at},
          ${commentsExcerpt},
          ${now}
        )
        ON CONFLICT(repo, number) DO UPDATE SET
          title = excluded.title,
          state = excluded.state,
          url = excluded.url,
          body = CASE WHEN length(excluded.body) > 0 THEN excluded.body ELSE issues.body END,
          labels_json = excluded.labels_json,
          comments_count = excluded.comments_count,
          updated_at = excluded.updated_at,
          comments_excerpt = COALESCE(excluded.comments_excerpt, issues.comments_excerpt),
          cached_at = excluded.cached_at`;
    }
  }

  private rowToCachedIssue(row: IssueRow): CachedIssueRecord {
    let labels: string[] = [];
    try {
      const parsed = JSON.parse(row.labels_json);
      if (Array.isArray(parsed)) {
        labels = parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      labels = [];
    }

    return {
      repo: row.repo,
      number: row.number,
      title: row.title,
      state: row.state === "closed" ? "closed" : "open",
      url: row.url,
      body: row.body,
      labels,
      comments_count: row.comments_count,
      created_at: row.created_at,
      updated_at: row.updated_at,
      comments_excerpt: row.comments_excerpt
    };
  }

  private queryInvestigationSummaries(repo?: string): SavedInvestigationSummary[] {
    this.ensureTables();
    const rows = repo
      ? this.sql<InvestigationRow>`SELECT id, repo, issue_number, issue_title, used_fallback, updated_at
          FROM investigations
          WHERE repo = ${repo}
          ORDER BY updated_at DESC
          LIMIT 50`
      : this.sql<InvestigationRow>`SELECT id, repo, issue_number, issue_title, used_fallback, updated_at
          FROM investigations
          ORDER BY updated_at DESC
          LIMIT 50`;

    return rows.map((row) => ({
      id: row.id,
      repo: row.repo,
      issue_number: row.issue_number,
      issue_title: row.issue_title,
      used_fallback: row.used_fallback === 1,
      updated_at: row.updated_at
    }));
  }

  private async summarizeTopIssues(
    repoFullName: string,
    openIssues: GitHubIssueItem[]
  ): Promise<Phase1IssueSummary[]> {
    const selected = openIssues.slice(0, 8);
    if (selected.length === 0) {
      return [];
    }

    const issueByNumber = new Map<number, GitHubIssueItem>(
      selected.map((issue) => [issue.number, issue])
    );

    const buildFallbackSummaries = (): Phase1IssueSummary[] =>
      selected.map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.url,
        plain_english_summary:
          trimText(issue.body, 180) ||
          `Open issue #${issue.number} in ${repoFullName}.`,
        difficulty: issue.labels.some((l) => /good first|easy/i.test(l))
          ? "easy"
          : issue.comments_count >= 6
            ? "hard"
            : "medium",
        why_it_matters:
          issue.labels.length > 0
            ? `Tagged with ${issue.labels.slice(0, 3).join(", ")} (${issue.comments_count} comments).`
            : `Recently updated open issue with ${issue.comments_count} comments.`,
        labels: issue.labels,
        comments_count: issue.comments_count
      }));

    const ai = createAI({ binding: this.env.AI });
    const issuePayload = selected.map((issue) => ({
      number: issue.number,
      title: issue.title,
      url: issue.url,
      labels: issue.labels,
      comments_count: issue.comments_count,
      body: trimText(issue.body, 500)
    }));

    const basePrompt = [
      `Summarize these ${selected.length} open GitHub issues from ${repoFullName} in short, plain English so a developer can quickly pick one to investigate.`,
      `Output raw JSON ONLY without markdown code fences (no \`\`\`) matching: {"issues": [{"number": number, "title": string, "url": string, "plain_english_summary": string, "difficulty": "easy"|"medium"|"hard", "why_it_matters": string}]}.`,
      `Rules:`,
      `- Preserve exact number, title, and url for each issue.`,
      `- plain_english_summary: 1-2 crisp sentences in plain English without jargon.`,
      `- why_it_matters: 1 concise sentence explaining developer/user impact.`,
      `- Return between ${Math.min(6, selected.length)} and ${selected.length} issues.`,
      `Issues JSON:\n${JSON.stringify(issuePayload)}`
    ].join("\n");

    let lastError = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const retryNote =
          attempt === 2
            ? `\n\nYour previous JSON failed validation with: ${lastError}. Fix it and output raw JSON only without markdown fences.`
            : "";

        const { text, finishReason } = await generateText({
          model: ai(LLAMA_MODEL_ID),
          system:
            "You are IssueAtlas, a concise senior software engineer. Output raw JSON only with no markdown fences or extra prose.",
          prompt: `${basePrompt}${retryNote}`,
          maxOutputTokens: 2048
        });

        try {
          const parsedRaw = extractJsonPayload(text);
          const validated = Phase1SummaryListSchema.safeParse(parsedRaw);
          if (!validated.success) {
            lastError = validated.error.message;
            console.error(
              `[IssueAtlas][phase1-summarize] Schema validation failed (attempt ${attempt}, finishReason=${String(finishReason)}): ${lastError} | tail=${JSON.stringify(text.slice(-200))}`
            );
            continue;
          }

          const merged: Phase1IssueSummary[] = [];
          const seen = new Set<number>();
          for (const item of validated.data.issues) {
            const original = issueByNumber.get(item.number);
            if (!original || seen.has(item.number)) continue;
            seen.add(item.number);
            merged.push({
              ...item,
              title: original.title,
              url: original.url,
              labels: original.labels,
              comments_count: original.comments_count
            });
          }

          if (merged.length > 0) {
            for (const summary of merged) {
              this.sql`UPDATE issues SET summary_json = ${JSON.stringify(summary)}
                WHERE repo = ${repoFullName} AND number = ${summary.number}`;
            }
            return merged;
          }
          lastError = "No matching issue numbers returned.";
        } catch (parseErr) {
          lastError = parseErr instanceof Error ? parseErr.message : String(parseErr);
          console.error(
            `[IssueAtlas][phase1-summarize] JSON parsing failed (attempt ${attempt}, finishReason=${String(finishReason)}): ${lastError} | tail=${JSON.stringify(text.slice(-200))}`
          );
        }
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return buildFallbackSummaries();
  }

  @callable()
  async loadRepo(repoInput: string): Promise<{
    activeRepo: RepoMetaState;
    topIssues: Phase1IssueSummary[];
  }> {
    this.ensureTables();
    this.setState({
      ...this.state,
      isLoadingRepo: true,
      lastError: null
    });

    try {
      const parsed = parseRepoUrl(repoInput);
      const token = this.getGitHubToken();

      const meta = await fetchRepoMeta(parsed.owner, parsed.repo, token);
      const [treeResult, openIssues] = await Promise.all([
        fetchCodeTree(meta.owner, meta.repo, meta.defaultBranch, token),
        fetchOpenIssues(meta.owner, meta.repo, token)
      ]);

      this.upsertRepoRow(meta, treeResult.paths, treeResult.truncated);
      this.upsertIssuesRows(meta.fullName, openIssues);

      const topIssues = await this.summarizeTopIssues(meta.fullName, openIssues);

      const activeRepo: RepoMetaState = {
        owner: meta.owner,
        repo: meta.repo,
        fullName: meta.fullName,
        defaultBranch: meta.defaultBranch,
        description: meta.description,
        stars: meta.stars,
        url: meta.url,
        treePathsCount: treeResult.paths.length,
        treeTruncated: treeResult.truncated,
        openIssuesCount: openIssues.length,
        loadedAt: Date.now()
      };

      const savedInvestigations = this.queryInvestigationSummaries();

      this.setState({
        ...this.state,
        activeRepo,
        topIssues,
        savedInvestigations,
        isLoadingRepo: false,
        lastError: null
      });

      return { activeRepo, topIssues };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to load GitHub repository.";
      this.setState({
        ...this.state,
        isLoadingRepo: false,
        lastError: message
      });
      throw new Error(message);
    }
  }

  @callable()
  async selectIssue(
    repoInput: string,
    issueNumber: number
  ): Promise<{ workflowId: string; repo: string; issueNumber: number }> {
    this.ensureTables();
    if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
      throw new Error("issueNumber must be a positive integer.");
    }

    const parsed = parseRepoUrl(repoInput);
    const repo = parsed.fullName;
    const token = this.getGitHubToken();

    // Ensure repo metadata + tree are cached if user triggers selectIssue directly.
    const repoRows = this.sql<RepoRow>`SELECT * FROM repos WHERE repo = ${repo} LIMIT 1`;
    if (repoRows.length === 0) {
      const meta = await fetchRepoMeta(parsed.owner, parsed.repo, token);
      const tree = await fetchCodeTree(
        meta.owner,
        meta.repo,
        meta.defaultBranch,
        token
      );
      this.upsertRepoRow(meta, tree.paths, tree.truncated);
    }

    // Ensure target issue is cached in SQLite.
    const issueRows = this.sql<IssueRow>`SELECT * FROM issues WHERE repo = ${repo} AND number = ${issueNumber} LIMIT 1`;
    if (issueRows.length === 0) {
      const single = await fetchSingleIssue(
        parsed.owner,
        parsed.repo,
        issueNumber,
        token
      );
      this.upsertIssuesRows(repo, [single]);
    }

    const runningStatus: WorkflowProgressState = {
      status: "running",
      step: 0,
      totalSteps: 5,
      label: "Starting investigation",
      detail: `Queuing durable workflow for ${repo}#${issueNumber}...`,
      repo,
      issueNumber
    };

    this.setState({
      ...this.state,
      lastError: null,
      workflowStatus: runningStatus
    });

    const workflowId = await this.runWorkflow(
      "ISSUE_INVESTIGATION_WORKFLOW",
      { repo, issueNumber },
      { metadata: { repo, issueNumber } }
    );

    this.setState({
      ...this.state,
      workflowStatus: {
        ...runningStatus,
        workflowId
      }
    });

    return { workflowId, repo, issueNumber };
  }

  @callable()
  async saveInvestigation(report: InvestigationReport): Promise<InvestigationReport> {
    this.ensureTables();
    const validated = InvestigationReportSchema.parse({
      ...report,
      created_at: report.created_at ?? Date.now()
    });
    const now = Date.now();
    const id = `${validated.repo}#${validated.issue_number}`;

    this.sql`INSERT INTO investigations (
        id, repo, issue_number, issue_title, report_json, used_fallback, created_at, updated_at
      ) VALUES (
        ${id},
        ${validated.repo},
        ${validated.issue_number},
        ${validated.issue_title},
        ${JSON.stringify(validated)},
        ${validated.used_past_issue_fallback ? 1 : 0},
        ${validated.created_at ?? now},
        ${now}
      )
      ON CONFLICT(id) DO UPDATE SET
        issue_title = excluded.issue_title,
        report_json = excluded.report_json,
        used_fallback = excluded.used_fallback,
        updated_at = excluded.updated_at`;

    const savedInvestigations = this.queryInvestigationSummaries();

    this.setState({
      ...this.state,
      activeReport: validated,
      savedInvestigations,
      lastError: null,
      workflowStatus: {
        status: "complete",
        step: 5,
        totalSteps: 5,
        label: "Investigation complete",
        detail: `Saved analysis for ${validated.repo}#${validated.issue_number}`,
        repo: validated.repo,
        issueNumber: validated.issue_number,
        workflowId: this.state.workflowStatus.workflowId
      }
    });

    return validated;
  }

  @callable()
  listInvestigations(repo?: string): SavedInvestigationSummary[] {
    const normalizedRepo = repo?.trim() ? parseRepoUrl(repo).fullName : undefined;
    return this.queryInvestigationSummaries(normalizedRepo);
  }

  @callable()
  openSavedInvestigation(repoInput: string, issueNumber: number): InvestigationReport {
    this.ensureTables();
    const repo = parseRepoUrl(repoInput).fullName;
    const rows = this.sql<InvestigationRow>`SELECT * FROM investigations
      WHERE repo = ${repo} AND issue_number = ${issueNumber}
      LIMIT 1`;
    if (rows.length === 0) {
      throw new Error(`No saved investigation found for ${repo}#${issueNumber}.`);
    }
    const report = InvestigationReportSchema.parse(JSON.parse(rows[0].report_json));
    this.setState({
      ...this.state,
      activeReport: report,
      lastError: null
    });
    return report;
  }

  /**
   * Internal RPC called by IssueInvestigationWorkflow via this.agent.
   */
  getInvestigationContext(
    repo: string,
    issueNumber: number
  ): InvestigationContextPayload {
    this.ensureTables();
    const repoRows = this.sql<RepoRow>`SELECT * FROM repos WHERE repo = ${repo} LIMIT 1`;
    if (repoRows.length === 0) {
      throw new Error(`Repository ${repo} is not cached in SQLite.`);
    }
    const repoRow = repoRows[0];
    let treePaths: string[] = [];
    try {
      const parsedTree = JSON.parse(repoRow.tree_json);
      if (Array.isArray(parsedTree)) {
        treePaths = parsedTree.filter((p): p is string => typeof p === "string");
      }
    } catch {
      treePaths = [];
    }

    const targetRows = this.sql<IssueRow>`SELECT * FROM issues
      WHERE repo = ${repo} AND number = ${issueNumber}
      LIMIT 1`;
    if (targetRows.length === 0) {
      throw new Error(`Target issue ${repo}#${issueNumber} is not cached in SQLite.`);
    }

    const otherRows = this.sql<IssueRow>`SELECT * FROM issues
      WHERE repo = ${repo} AND number != ${issueNumber}
      ORDER BY updated_at DESC
      LIMIT 60`;

    return {
      repo: repoRow.repo,
      owner: repoRow.owner,
      repoName: repoRow.name,
      defaultBranch: repoRow.default_branch,
      treePaths,
      targetIssue: this.rowToCachedIssue(targetRows[0]),
      cachedIssues: otherRows.map((row) => this.rowToCachedIssue(row))
    };
  }

  /**
   * Internal RPC called by IssueInvestigationWorkflow to persist newly discovered issues.
   */
  cacheIssues(repo: string, records: CachedIssueRecord[]): void {
    this.upsertIssuesRows(repo, records);
  }

  /**
   * Read helper for Worker GET /api/issues endpoint.
   */
  queryCachedIssues(repo: string): CachedIssueRecord[] {
    this.ensureTables();
    const rows = this.sql<IssueRow>`SELECT * FROM issues
      WHERE repo = ${repo}
      ORDER BY updated_at DESC
      LIMIT 50`;
    return rows.map((row) => this.rowToCachedIssue(row));
  }

  /**
   * Read helper for Worker GET /api/investigations endpoint.
   */
  queryInvestigations(repo?: string): InvestigationReport[] {
    this.ensureTables();
    const rows = repo
      ? this.sql<InvestigationRow>`SELECT * FROM investigations
          WHERE repo = ${repo}
          ORDER BY updated_at DESC
          LIMIT 25`
      : this.sql<InvestigationRow>`SELECT * FROM investigations
          ORDER BY updated_at DESC
          LIMIT 25`;

    const reports: InvestigationReport[] = [];
    for (const row of rows) {
      try {
        reports.push(InvestigationReportSchema.parse(JSON.parse(row.report_json)));
      } catch {
        // Skip corrupt rows safely.
      }
    }
    return reports;
  }

  async onWorkflowProgress(
    _workflowName: string,
    workflowId: string,
    progress: unknown
  ): Promise<void> {
    if (!progress || typeof progress !== "object") return;
    const p = progress as Partial<WorkflowProgressState>;
    this.setState({
      ...this.state,
      workflowStatus: {
        status: p.status ?? "running",
        step: typeof p.step === "number" ? p.step : this.state.workflowStatus.step,
        totalSteps:
          typeof p.totalSteps === "number"
            ? p.totalSteps
            : this.state.workflowStatus.totalSteps,
        label: p.label ?? this.state.workflowStatus.label,
        detail: p.detail ?? this.state.workflowStatus.detail,
        repo: p.repo ?? this.state.workflowStatus.repo,
        issueNumber: p.issueNumber ?? this.state.workflowStatus.issueNumber,
        workflowId
      }
    });
  }

  async onWorkflowError(
    _workflowName: string,
    workflowId: string,
    error: string
  ): Promise<void> {
    this.setState({
      ...this.state,
      lastError: error,
      workflowStatus: {
        ...this.state.workflowStatus,
        status: "error",
        workflowId,
        label: "Investigation failed",
        detail: error,
        error
      }
    });
  }

  async onChatMessage(
    _onFinish: GenerateTextOnFinishCallback<ToolSet>,
    options?: OnChatMessageOptions
  ): Promise<Response | undefined> {
    this.ensureTables();
    const ai = createAI({ binding: this.env.AI });

    const activeRepoNote = this.state.activeRepo
      ? `Active repository: ${this.state.activeRepo.fullName} (default branch: ${this.state.activeRepo.defaultBranch}, ${this.state.activeRepo.treePathsCount} code paths cached, ${this.state.topIssues.length} summarized issues).`
      : "No repository is currently loaded.";

    const activeReportNote = this.state.activeReport
      ? `Active investigation report: ${this.state.activeReport.repo}#${this.state.activeReport.issue_number} ("${this.state.activeReport.issue_title}"). Root cause: ${this.state.activeReport.root_cause_summary}`
      : "No active investigation report is open.";

    const systemPrompt = [
      "You are IssueAtlas, an expert Cloudflare & open-source codebase investigator.",
      "Help developers pick GitHub issues, inspect past similar issues, understand root causes, and plan clean fixes.",
      activeRepoNote,
      activeReportNote,
      `Saved investigations in SQLite: ${this.state.savedInvestigations.length}.`,
      "When the user pastes a GitHub URL or asks to load a repo, call the loadRepo tool.",
      "When the user asks to investigate a specific issue number, call the investigateIssue tool.",
      "When the user asks follow-up questions about cached issues or past investigations, call searchSavedInvestigations to ground your answer in SQLite data."
    ].join("\n");

    const result = streamText({
      model: ai(LLAMA_MODEL_ID),
      system: systemPrompt,
      messages: await convertToModelMessages(this.messages),
      maxOutputTokens: 2048,
      abortSignal: options?.abortSignal,
      stopWhen: stepCountIs(5),
      tools: {
        loadRepo: tool({
          description:
            "Load a public GitHub repository URL or owner/repo slug, cache its tree and open issues in SQLite, and summarize the top issues.",
          inputSchema: z.object({
            repoUrl: z
              .string()
              .min(1)
              .describe("GitHub repo URL (e.g. https://github.com/cloudflare/agents) or owner/repo")
          }),
          execute: async ({ repoUrl }) => {
            const loaded = await this.loadRepo(repoUrl);
            return {
              repo: loaded.activeRepo.fullName,
              defaultBranch: loaded.activeRepo.defaultBranch,
              stars: loaded.activeRepo.stars,
              treePathsCount: loaded.activeRepo.treePathsCount,
              summarizedIssues: loaded.topIssues.map((i) => ({
                number: i.number,
                title: i.title,
                difficulty: i.difficulty,
                summary: i.plain_english_summary
              }))
            };
          }
        }),

        investigateIssue: tool({
          description:
            "Launch the 5-step durable investigation workflow for a specific GitHub issue number.",
          inputSchema: z.object({
            repo: z
              .string()
              .optional()
              .describe("Repository URL or owner/repo; defaults to currently active repo."),
            issueNumber: z.number().int().positive()
          }),
          execute: async ({ repo, issueNumber }) => {
            const targetRepo = repo?.trim() || this.state.activeRepo?.fullName;
            if (!targetRepo) {
              return {
                error: "No repository is active. Load a repository first with loadRepo."
              };
            }
            const started = await this.selectIssue(targetRepo, issueNumber);
            return {
              status: "started",
              workflowId: started.workflowId,
              repo: started.repo,
              issueNumber: started.issueNumber,
              note: "Live 5-step progress is streaming to the right pane."
            };
          }
        }),

        searchSavedInvestigations: tool({
          description:
            "Search cached GitHub issues and saved InvestigationReports stored in this agent's SQLite database.",
          inputSchema: z.object({
            query: z
              .string()
              .optional()
              .describe("Keyword, file path, or issue title substring to match."),
            repo: z
              .string()
              .optional()
              .describe("Optional owner/repo filter."),
            issueNumber: z
              .number()
              .int()
              .positive()
              .optional()
          }),
          execute: async ({ query, repo, issueNumber }) => {
            this.ensureTables();
            const normalizedRepo = repo?.trim()
              ? parseRepoUrl(repo).fullName
              : undefined;
            const pattern = query?.trim() ? `%${query.trim()}%` : "%";

            const reportRows = normalizedRepo
              ? this.sql<InvestigationRow>`SELECT * FROM investigations
                  WHERE repo = ${normalizedRepo}
                    AND (${issueNumber ?? null} IS NULL OR issue_number = ${issueNumber ?? 0})
                    AND (issue_title LIKE ${pattern} OR report_json LIKE ${pattern})
                  ORDER BY updated_at DESC
                  LIMIT 5`
              : this.sql<InvestigationRow>`SELECT * FROM investigations
                  WHERE (${issueNumber ?? null} IS NULL OR issue_number = ${issueNumber ?? 0})
                    AND (issue_title LIKE ${pattern} OR report_json LIKE ${pattern})
                  ORDER BY updated_at DESC
                  LIMIT 5`;

            const issueRows = normalizedRepo
              ? this.sql<IssueRow>`SELECT * FROM issues
                  WHERE repo = ${normalizedRepo}
                    AND (${issueNumber ?? null} IS NULL OR number = ${issueNumber ?? 0})
                    AND (title LIKE ${pattern} OR body LIKE ${pattern})
                  ORDER BY updated_at DESC
                  LIMIT 8`
              : this.sql<IssueRow>`SELECT * FROM issues
                  WHERE (${issueNumber ?? null} IS NULL OR number = ${issueNumber ?? 0})
                    AND (title LIKE ${pattern} OR body LIKE ${pattern})
                  ORDER BY updated_at DESC
                  LIMIT 8`;

            return {
              savedInvestigations: reportRows.map((row) => {
                const parsed = JSON.parse(row.report_json) as InvestigationReport;
                return {
                  repo: parsed.repo,
                  issue_number: parsed.issue_number,
                  issue_title: parsed.issue_title,
                  root_cause_summary: parsed.root_cause_summary,
                  origin_files: parsed.origin_files,
                  fix_plan: parsed.fix_plan,
                  used_past_issue_fallback: parsed.used_past_issue_fallback
                };
              }),
              cachedIssues: issueRows.map((row) => ({
                repo: row.repo,
                number: row.number,
                state: row.state,
                title: row.title,
                url: row.url,
                body_excerpt: trimText(row.body, 280),
                comments_excerpt: row.comments_excerpt
                  ? trimText(row.comments_excerpt, 280)
                  : null
              }))
            };
          }
        })
      }
    });

    return result.toUIMessageStreamResponse();
  }
}
