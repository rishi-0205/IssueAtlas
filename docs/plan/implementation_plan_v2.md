# IssueAtlas — Implementation Plan

## Goal Description

Build **IssueAtlas**, a full-stack developer tool running on **Cloudflare Workers Free Plan** using the **Cloudflare Agents SDK** (`agents`, `@cloudflare/ai-chat`, `agents/workflows`, `agents/models/ai-sdk`).

A developer pastes any public GitHub repository URL (or clicks one of three sample repo chips: `cloudflare/agents`, `fastapi/fastapi`, `vitejs/vite`), and IssueAtlas executes a **two-phase pipeline**:
1. **Phase 1 (Fast Repo Load in `IssueAtlasAgent`):** Fetches repository metadata, a filtered code-only file tree (capped at 300 paths), and the latest ~30 open issues (excluding PRs) via the GitHub REST API; caches them in the Durable Object's embedded SQLite database (`this.sql`); summarizes the top 6–8 open issues in plain English using Llama 3.3 (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) on Workers AI; and syncs clickable issue cards to the frontend via `this.setState()`.
2. **Phase 2 (Deep-Dive Investigation in `IssueInvestigationWorkflow`):** When the user clicks an issue card (invoking `@callable() selectIssue`) or asks to investigate it in chat, `IssueAtlasAgent` launches a 5-step durable `AgentWorkflow` (`this.runWorkflow`) that streams live progress updates (`this.reportProgress()` → `onWorkflowProgress` → `this.setState()`):
   - **Step 1:** Combines cached SQLite issues with a live GitHub Search Issues query (`GET /search/issues` across open & closed history using `URLSearchParams`), deduplicates and ranks matches, caches newly discovered issues in SQLite, and fetches comments on the top 2–3 similar closed issues.
   - **Step 2:** Uses Llama 3.3 with the cached code tree and past-issue clues to select 3–5 candidate origin file paths.
   - **Step 3:** Fetches those 3–5 source files from GitHub, truncating each to ~4 KB.
   - **Step 4:** Generates a Zod-validated `InvestigationReport` via Llama 3.3 (explicitly citing which past issues gave origin clues vs. solution ideas, listing all similar issues examined, and setting `used_past_issue_fallback` when falling back to direct code analysis), retrying once if JSON/Zod validation fails.
   - **Step 5:** Saves the report to `IssueAtlasAgent`'s SQLite `investigations` table via `this.agent.saveInvestigation(report)` and syncs it to the UI via `this.setState()`.

Afterward, users can ask follow-up questions across browser reloads via `AIChatAgent` + `useAgentChat`, backed by agent tools (`loadRepo`, `investigateIssue`, `searchSavedInvestigations`) querying SQLite.

---

## Architecture Overview

```mermaid
flowchart LR
    UI["React + Vite + Tailwind UI<br/>(useAgent + useAgentChat)"]
    Worker["Worker Entry (src/server.ts)<br/>routeAgentRequest + /api/* GET + Static Assets"]
    Agent["IssueAtlasAgent (Durable Object)<br/>AIChatAgent + SQLite (repos, issues, investigations)<br/>@callable() + Chat Tools"]
    WF["IssueInvestigationWorkflow (AgentWorkflow)<br/>5 Durable Steps + reportProgress()"]
    AI["Workers AI Binding (env.AI)<br/>@cf/meta/llama-3.3-70b-instruct-fp8-fast"]
    GH["GitHub REST API<br/>(repos, trees, issues, search, comments, contents)"]

    UI <-->|"WebSocket RPC & Chat Stream"| Worker
    Worker <--> Agent
    Agent -->|"this.runWorkflow()"| WF
    WF -->|"reportProgress() & this.agent RPC"| Agent
    Agent -->|"createAI()"| AI
    WF -->|"createAI()"| AI
    Agent -->|"fetch + URLSearchParams"| GH
    WF -->|"fetch + URLSearchParams"| GH
```

---

## User Review Required

> [!IMPORTANT]
> **Static Assets (`./dist`) + Local Dev & Deploy Workflow**
> - To satisfy both `assets: { directory: "./dist" }` in `wrangler.jsonc` and clean `npm run dev` / `npx wrangler deploy` commands without `@cloudflare/vite-plugin` path overrides (`dist/client` vs `./dist`), Vite will compile the React + Tailwind frontend directly into `./dist` (`npm run build`), while Wrangler compiles `src/server.ts` using its built-in esbuild (v0.21+ native TC39 standard decorator support for `@callable()` with `"extends": "agents/tsconfig"` and no `experimentalDecorators`).
> - During `npm run dev`, we will run Vite dev server (HMR on `:5173`, proxying `/agents` WebSockets and `/api` HTTP endpoints) alongside `wrangler dev --port 8787`, or fallback to `vite build && wrangler dev` if needed. During execution we will verify `@callable()` works cleanly under Wrangler's bundler.

> [!NOTE]
> **Workers AI & GitHub Token in Local Dev**
> - `wrangler.jsonc` configures `"ai": { "binding": "AI", "remote": true }` so `wrangler dev` runs Durable Objects, SQLite, and Workflows locally while sending Llama 3.3 inference to Cloudflare Workers AI (requires `npx wrangler login`).
> - `GITHUB_TOKEN` is read from Worker Secrets (`wrangler secret put GITHUB_TOKEN` in production, or `.dev.vars` locally) and gracefully falls back to unauthenticated GitHub REST requests locally (subject to GitHub's 60 req/hr unauthenticated limit).

---

## Proposed Changes

### 1. Project Configuration & Tooling

#### [NEW] [package.json](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/package.json)
- Dependencies: `agents`, `@cloudflare/ai-chat`, `ai`, `@ai-sdk/provider`, `zod`, `react`, `react-dom`, `lucide-react` (clean developer icons).
- Dev dependencies: `typescript`, `vite`, `@vitejs/plugin-react`, `tailwindcss`, `@tailwindcss/vite`, `@types/react`, `@types/react-dom`, `wrangler`, `vitest`, `concurrently`.
- Scripts:
  - `"dev"`: `"npm run build && concurrently -n worker,vite \"npx wrangler dev --port 8787\" \"npx vite --port 5173\""` (or `"vite build && wrangler dev"` — wait: running `wrangler dev` + `vite` proxy gives instant HMR while serving static assets from `./dist` on production deploy).
  - `"build"`: `"vite build"`
  - `"deploy"`: `"npm run build && npx wrangler deploy"`
  - `"types"`: `"npx wrangler types env.d.ts"`
  - `"test"`: `"vitest run"`
  - `"typecheck"`: `"tsc --noEmit"`

#### [NEW] [tsconfig.json](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/tsconfig.json)
- Extends `"agents/tsconfig"` (sets modern ES target + standard TC39 decorator support without `experimentalDecorators`), includes `src/**/*`, `test/**/*`, and `env.d.ts` (with `jsx: "react-jsx"`).

#### [NEW] [vite.config.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/vite.config.ts)
- Uses `@vitejs/plugin-react` and `@tailwindcss/vite`.
- Outputs to `dist` (`build.outDir = "dist"`, `emptyOutDir = true`).
- Configures `server.proxy` for `/agents` (`target: "http://127.0.0.1:8787"`, `ws: true`, `changeOrigin: true`) and `/api` (`target: "http://127.0.0.1:8787"`, `changeOrigin: true`) during `npm run dev`.

#### [NEW] [wrangler.jsonc](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/wrangler.jsonc)
- `"name": "issue-atlas"`, `"main": "src/server.ts"`, `"compatibility_date": "2026-12-04"`, `"compatibility_flags": ["nodejs_compat"]`.
- `"ai": { "binding": "AI", "remote": true }`.
- `"observability": { "traces": { "enabled": true } }`.
- `"assets": { "directory": "./dist", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/agents/*", "/api/*"] }`.
- `"durable_objects": { "bindings": [{ "name": "IssueAtlasAgent", "class_name": "IssueAtlasAgent" }] }`.
- `"migrations": [{ "tag": "v1", "new_sqlite_classes": ["IssueAtlasAgent"] }]`.
- `"workflows": [{ "name": "issue-investigation-workflow", "binding": "ISSUE_INVESTIGATION_WORKFLOW", "class_name": "IssueInvestigationWorkflow" }]`.

#### [NEW] [.dev.vars.example](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/.dev.vars.example) & [.gitignore](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/.gitignore)
- `.dev.vars.example` showing optional `GITHUB_TOKEN=ghp_...` for local development.
- `.gitignore` ignoring `node_modules/`, `dist/`, `.wrangler/`, `.dev.vars`, `env.d.ts` (or commit generated `env.d.ts` if preferred — keeping `.dev.vars` strictly ignored).

---

### 2. Data Schemas & GitHub REST Client

#### [NEW] [src/schemas.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/schemas.ts)
Defines all Zod schemas and TypeScript types shared across backend and frontend:
- `IssueDifficultySchema`: `z.enum(["easy", "medium", "hard"])`
- `Phase1IssueSummarySchema`:
  - `number`, `title`, `url`, `plain_english_summary`, `difficulty`, `why_it_matters`
  - Plus optional UI metadata (`labels: z.array(z.string()).default([])`, `comments_count: z.number().default(0)`).
- `OriginFileSchema`:
  - `path`, `github_url`, `reason`, `cited_issue_numbers: z.array(z.number().int())`
- `FixStepSchema`:
  - `step` (integer 1-based), `details`, `cited_issue_numbers: z.array(z.number().int())`
- `SimilarIssueEntrySchema`:
  - `number`, `title`, `state` (`"open" | "closed"`), `url`
  - `used_for`: `z.enum(["origin_clue", "solution_idea", "both", "context_only"])`
  - `how_it_was_solved`: `z.string().nullable()` (concise explanation from closed issue comments or `null` if open/unsolved)
- `InvestigationReportSchema`:
  - `repo` (`owner/repo`), `issue_number`, `issue_title`, `issue_url`, `root_cause_summary`, `origin_files`, `fix_plan`, `similar_issues`, `used_past_issue_fallback: z.boolean()`, `created_at` (optional epoch ms)
- `CandidateFilesSchema` (Workflow Step 2 output): `{ candidate_paths: z.array(z.string()).min(1).max(5), reasoning: z.string() }`
- `WorkflowProgressState` & `IssueAtlasState`: synced via `this.setState()` (`activeRepo`, `topIssues`, `workflowStatus`, `activeReport`, `savedInvestigations`, `lastError`).
- Helper `extractJsonPayload(rawText)` that strips markdown code fences and extracts the outermost JSON object/array cleanly before `schema.safeParse()`.

#### [NEW] [src/github.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/github.ts)
Pure, free-tier-conscious GitHub REST client (`https://api.github.com`) with `GITHUB_TOKEN` header injection (falling back to unauthenticated requests when absent), explicit `URLSearchParams` on all GET query strings, and clear `GitHubApiError` messages (including rate-limit `X-RateLimit-Reset` context):
- Constants:
  - `MAX_TREE_PATHS = 300`
  - `MAX_OPEN_ISSUES = 30`
  - `MAX_SEARCH_ISSUES = 20`
  - `MAX_ISSUE_BODY_CHARS = 1000`
  - `MAX_FILE_BYTES = 4096`
- Helper `parseRepoUrl(input: string): { owner: string; repo: string; fullName: string }` accepting full `https://github.com/owner/repo` URLs (with trailing paths/slashes/`.git`) or `owner/repo` shorthand.
- Helper `filterCodeTreePaths(items)` stripping `node_modules/`, `dist/`, `build/`, `.next/`, `.git/`, `coverage/`, `vendor/`, lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `Cargo.lock`, `poetry.lock`), images, fonts, archives, and binary extensions, keeping `blob` entries prioritized by source/config depth and capped at `300`.
- `fetchRepoMeta(owner, repo, token?)`: `GET /repos/{owner}/{repo}` → `{ owner, repo, fullName, defaultBranch, description, stars, url }`.
- `fetchCodeTree(owner, repo, branch, token?)`: `GET /repos/{owner}/{repo}/git/trees/{branch}` with `URLSearchParams({ recursive: "1" })` → filtered & capped `string[]` + `truncated: boolean`.
- `fetchOpenIssues(owner, repo, token?)`: `GET /repos/{owner}/{repo}/issues` with `URLSearchParams({ state: "open", sort: "updated", direction: "desc", per_page: "50" })` → filters out PRs (`!item.pull_request`), trims body to `<= 1000` chars, returns up to `30` normalized issues.
- `searchSimilarIssues(owner, repo, keywords, labels, excludeNumber, token?)`: sanitizes keywords (strips GitHub search operators/punctuation and stopwords, keeps **4–5 cleaned keywords**), optionally includes safe label filters, and truncates terms so total `q = repo:{owner}/{repo} is:issue ...` stays strictly **under 200 characters** (`<= 195` chars) to avoid GitHub's 256-char `422` error. Built cleanly via `URLSearchParams({ q, sort: "updated", order: "desc", per_page: "20" })` on `GET /search/issues` across open & closed history, excludes `excludeNumber` and PRs, returns up to `20` matches.
- `fetchIssueComments(owner, repo, issueNumber, token?)`: `GET /repos/{owner}/{repo}/issues/{issueNumber}/comments` with `URLSearchParams({ per_page: "10" })` → returns trimmed comments (<= 600 chars each, capped total <= 2500 chars) for closed-issue resolution context.
- `fetchFileContent(owner, repo, path, branch, token?)`: `GET /repos/{owner}/{repo}/contents/{encodedPath}` with `URLSearchParams({ ref: branch })`, decodes base64 UTF-8 cleanly via `Uint8Array` + `TextDecoder` (works in Workers without Node Buffer assumptions), truncates cleanly to `<= 4096` bytes with a truncation marker.

---

### 3. Backend Agent, Workflow & Worker Entry Point

#### [NEW] [src/agent.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/agent.ts)
Exports `IssueAtlasAgent extends AIChatAgent<Env, IssueAtlasState>`:
- `initialState: IssueAtlasState`: `{ activeRepo: null, topIssues: [], workflowStatus: { status: "idle", step: 0, totalSteps: 5, label: "", detail: "" }, activeReport: null, savedInvestigations: [] }`.
- `onStart()`: creates 3 SQLite tables via `this.sql`:
  - `repos (repo TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, default_branch TEXT NOT NULL, description TEXT, stars INTEGER NOT NULL DEFAULT 0, tree_json TEXT NOT NULL, tree_truncated INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`
  - `issues (repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL, state TEXT NOT NULL, url TEXT NOT NULL, body TEXT NOT NULL, labels_json TEXT NOT NULL, comments_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, comments_excerpt TEXT, summary_json TEXT, cached_at INTEGER NOT NULL, PRIMARY KEY (repo, number))`
  - `investigations (id TEXT PRIMARY KEY, repo TEXT NOT NULL, issue_number INTEGER NOT NULL, issue_title TEXT NOT NULL, report_json TEXT NOT NULL, used_fallback INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`
- `@callable() async loadRepo(repoInput: string)`:
  1. Parses repo (`owner/repo`).
  2. Runs `fetchRepoMeta`, `fetchCodeTree`, `fetchOpenIssues` using `this.env.GITHUB_TOKEN`.
  3. Caches repo + tree in `repos` and ~30 open issues in `issues` inside `this.sql`.
  4. Calls Llama 3.3 via `createAI({ binding: this.env.AI })` (`generateText`) to summarize the top 6–8 open issues into `Phase1IssueSummarySchema[]` (with 1 JSON retry + deterministic fallback if needed so Phase 1 never fails abruptly).
  5. Calls `this.setState(...)` updating `activeRepo`, `topIssues`, `savedInvestigations` (for repo), and resetting `workflowStatus`.
- `@callable() async selectIssue(repoInput: string, issueNumber: number)`:
  1. Normalizes `repo` (`owner/repo`) and verifies the issue is cached (fetches single issue if missing).
  2. Sets `workflowStatus` in `this.setState()` to `{ status: "running", step: 0, totalSteps: 5, label: "Starting investigation", detail: "Launching durable workflow..." }`.
  3. Calls `await this.runWorkflow("ISSUE_INVESTIGATION_WORKFLOW", { repo, issueNumber }, { metadata: { repo, issueNumber } })` and returns `{ instanceId, repo, issueNumber }`.
- `@callable() async saveInvestigation(report: InvestigationReport)`:
  1. Validates with `InvestigationReportSchema.parse(report)`.
  2. Upserts into `investigations` (`id = "${report.repo}#${report.issue_number}"`) via `this.sql`.
  3. Reloads `savedInvestigations` list (lightweight summary rows) and calls `this.setState(...)` with `activeReport`, `savedInvestigations`, and `workflowStatus: { status: "complete", step: 5, totalSteps: 5, label: "Complete", detail: "Investigation saved to SQLite" }`.
- `@callable() listInvestigations(repo?: string)` and `@callable() openSavedInvestigation(repo: string, issueNumber: number)`:
  - Reads saved reports from `investigations` table; `openSavedInvestigation` sets `activeReport` in `this.setState()` for the right-pane switcher.
- Internal RPC methods called by `IssueInvestigationWorkflow` via `this.agent`:
  - `getInvestigationContext(repo: string, issueNumber: number)` → returns `{ repoMeta, treePaths, targetIssue, cachedIssues }` from `repos` & `issues` SQLite tables.
  - `cacheIssues(repo: string, issues: CachedIssueRecord[])` → upserts newly discovered open/closed issues and `comments_excerpt` into `issues` table.
- Workflow lifecycle hooks on `IssueAtlasAgent`:
  - `async onWorkflowProgress(_workflowName, _instanceId, progress)` → updates `this.state.workflowStatus` via `this.setState()`.
  - `async onWorkflowError(_workflowName, _instanceId, error)` → sets `workflowStatus` to `{ status: "error", ... }` via `this.setState()`.
- HTTP query helpers (called via DO RPC from `src/server.ts` GET endpoints):
  - `queryCachedIssues(repo: string)` and `queryInvestigations(repo?: string)`.
- `async onChatMessage()`:
  - Uses `createAI({ binding: this.env.AI })` with `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.
  - Uses `streamText({ model, system, messages: await convertToModelMessages(this.messages), tools, stopWhen: stepCountIs(5) })`.
  - System prompt includes `activeRepo`, `activeReport` summary (if any), and instructions to use tools rather than guessing repo facts.
  - Tools:
    - `loadRepo`: loads a GitHub repo URL/slug via `this.loadRepo(repoUrl)` and returns summarized top issues.
    - `investigateIssue`: triggers `this.selectIssue(repo, issueNumber)` for an issue number.
    - `searchSavedInvestigations`: queries `issues` and `investigations` tables in `this.sql` (matching keyword / repo / issue number) so follow-up questions work across reloads.
  - Returns `result.toUIMessageStreamResponse()`.

#### [NEW] [src/workflow.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/workflow.ts)
Exports `IssueInvestigationWorkflow extends AgentWorkflow<IssueAtlasAgent, InvestigationWorkflowParams>`:
- Implements 5 durable `step.do(...)` steps, calling `await this.reportProgress(...)` at each stage:
  1. **`step-1-similar-issues`**:
     - Calls `this.agent.getInvestigationContext(repo, issueNumber)`.
     - Extracts and cleans 4–5 search keywords & labels from `targetIssue`.
     - Calls `searchSimilarIssues(...)` (`GET /search/issues` across open & closed history, `URLSearchParams`, `q < 200` chars, capped to 20) inside a `try/catch`. If `/search/issues` fails or is rate-limited, catches the error cleanly and falls back to the cached SQLite issues (`cachedIssues`) instead of failing Step 1.
     - Deduplicates by issue `number` across SQLite `cachedIssues` + GitHub search results (if available), ranks by keyword + label overlap + closed-resolution priority.
     - Calls `this.agent.cacheIssues(...)` to persist any newly found issues in SQLite.
     - Fetches comments (`fetchIssueComments`) for the top 2–3 similar closed issues (gracefully skipping individual comment fetch errors) and attaches excerpts.
  2. **`step-2-candidate-files`**:
     - Prompts Llama 3.3 with `targetIssue`, the 300-path code tree, and file/module clues from similar issues to choose 3–5 candidate file paths (validated/filtered against `treePaths`, falling back to top relevant tree paths if none match).
  3. **`step-3-fetch-source-files`**:
     - Fetches up to 5 candidate files in parallel (`Promise.allSettled`) via `fetchFileContent(...)`, truncating each to ~4 KB.
  4. **`step-4-generate-report`**:
     - Prompts Llama 3.3 with `targetIssue`, truncated source files, and ranked similar issues (with closed comments) to emit `InvestigationReport` JSON matching `InvestigationReportSchema`.
     - Strips markdown fences, validates with `InvestigationReportSchema.safeParse(...)`; if invalid, retries **once** with the Zod/JSON parse errors included in the prompt.
     - Ensures `similar_issues` covers the ranked candidates and sets `used_past_issue_fallback` accurately (`true` if no past issues provided origin or solution clues).
  5. **`step-5-save-report`**:
     - Calls `await this.agent.saveInvestigation(report)` inside `step.do`, which persists to SQLite `investigations` and syncs UI state via `this.setState()`.

#### [NEW] [src/server.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/server.ts)
- Re-exports `IssueAtlasAgent` and `IssueInvestigationWorkflow`.
- Default `fetch(request, env, ctx)`:
  1. First calls `routeAgentRequest(request, env)`.
  2. Handles clean URL-query-param GET endpoints with `new URL(request.url).searchParams` validation:
     - `GET /api/health` → `200` JSON health status.
     - `GET /api/issues?agent=<sessionId>&repo=owner/repo` → requires and validates both `agent` (`sessionId`, non-empty safe identifier) and `repo` (`owner/repo`), fetches cached issues via `getAgentByName(env.IssueAtlasAgent, sessionId).queryCachedIssues(repo)`.
     - `GET /api/investigations?agent=<sessionId>&repo=owner/repo` → requires and validates `agent` (`sessionId`) plus optional `repo`, returns saved investigations via `getAgentByName(env.IssueAtlasAgent, sessionId).queryInvestigations(repo)`.
     - Returns `400` JSON for missing/invalid query parameters (`agent` or `repo`), `405` for non-GET on `/api/*`.
  3. Falls back to `env.ASSETS.fetch(request)` (or `404` if missing).

---

### 4. Frontend UI (React + Vite + Tailwind v4)

Clean dark-slate developer workbench layout (`two-pane`):
- **Left Pane (~42% width on desktop, stacked on mobile):**
  - Header with IssueAtlas brand mark, connection status indicator, and active repo pill (`owner/repo` + star count + default branch).
  - Repo URL input + `Load Repo` button + 3 one-click demo buttons: `cloudflare/agents`, `fastapi/fastapi`, `vitejs/vite`.
  - Scrollable **Top Open Issues** clickable cards showing `#number`, title, difficulty badge (`easy` / `medium` / `hard`), plain-English summary, "Why it matters", and active/investigated indicator. Clicking a card invokes `agent.stub.selectIssue(activeRepo.fullName, issue.number)`.
  - Persistent **Follow-up Chat** section powered by `useAgentChat({ agent })` (text input only, no voice UI; shows user & assistant turns + tool execution badges + reload persistence).
- **Right Pane (~58% width on desktop):**
  - **Saved Investigations Switcher** bar at top listing persisted SQLite investigations across reloads; clicking any switches `activeReport` via `agent.stub.openSavedInvestigation(...)`.
  - **Live 5-Step Progress Bar** (`WorkflowProgress.tsx`) visible whenever Phase 2 runs (or shows error alert if failed), reflecting `state.workflowStatus` (`Step 1/5` through `Step 5/5`).
  - **Structured Investigation Report** (`InvestigationView.tsx`):
    - Issue title + clickable GitHub link + fallback banner if `used_past_issue_fallback === true` explaining it used direct code analysis.
    - **Root Cause Summary** card.
    - **Candidate Origin Files** cards with clickable GitHub blob URLs, reasoning, and explicit badges citing which past issue(s) pointed to that origin file.
    - **Step-by-Step Fix Plan** numbered steps citing which solved past issue(s) inspired each fix step.
    - **All Similar Past Issues Examined** full table/list showing every similar open/closed issue checked (whether used or not), state badge (`open`/`closed`), `used_for` tag (`origin_clue`, `solution_idea`, `both`, `context_only`), clickable GitHub issue link, and `how_it_was_solved` summary.

Files:
- **[NEW] [index.html](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/index.html)**
- **[NEW] [src/styles.css](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/styles.css)** (Tailwind v4 `@import "tailwindcss";` + clean typography & scrollbar styling)
- **[NEW] [src/main.tsx](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/main.tsx)**
- **[NEW] [src/App.tsx](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/App.tsx)**: generates and persists a unique per-browser `sessionId` via `crypto.randomUUID()` in `localStorage` (no hardcoded `"default"` instance name), passes `name: sessionId` into `useAgent<IssueAtlasAgent, IssueAtlasState>({ agent: "IssueAtlasAgent", name: sessionId, ... })`, connects `useAgentChat({ agent })`, and passes `?agent=${sessionId}` on any `/api/*` requests.
- **[NEW] [src/components/RepoPanel.tsx](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/components/RepoPanel.tsx)**
- **[NEW] [src/components/ChatPanel.tsx](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/components/ChatPanel.tsx)**
- **[NEW] [src/components/WorkflowProgress.tsx](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/components/WorkflowProgress.tsx)**
- **[NEW] [src/components/InvestigationView.tsx](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/src/components/InvestigationView.tsx)**

---

### 5. Testing & Documentation

- **[NEW] [vitest.config.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/vitest.config.ts)**
- **[NEW] [test/github.test.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/test/github.test.ts)**:
  - Tests `parseRepoUrl` across URLs and `owner/repo` inputs.
  - Tests `fetchCodeTree` filtering (`node_modules`, `dist`, `build`, lockfiles, images, binaries removed) and `300` path cap.
  - Tests `fetchOpenIssues` PR filtering (`!item.pull_request`), `30` issue cap, and `1000`-char body trimming.
  - Tests `searchSimilarIssues` `URLSearchParams` query construction (`repo:{owner}/{repo} is:issue ...`), 4–5 cleaned keyword cap, strict `< 200` char `q` length guard even on long titles/labels, exclusion of target issue, and `20` match cap.
  - Tests `fetchFileContent` UTF-8 base64 decoding and `4096`-byte truncation.
  - Tests clean error handling on 403 rate limit / 404 not found.
- **[NEW] [test/schemas.test.ts](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/test/schemas.test.ts)**:
  - Tests `Phase1IssueSummarySchema` and `InvestigationReportSchema` with valid payloads (both normal and `used_past_issue_fallback: true`) and malformed payloads (missing fields, invalid URLs, invalid `used_for` enum, non-integer issue numbers).
  - Tests `extractJsonPayload` stripping markdown fences and parsing valid JSON vs throwing on garbage.
- **[NEW] [docs/plan/plan-v1.md](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/docs/plan/plan-v1.md)**: Snapshot of this approved implementation plan (plus `plan-v2.md` if any later revision occurs).
- **[NEW] [PROMPTS.md](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/PROMPTS.md)**: Prompt log recording our prompts across the build.
- **[NEW] [README.md](file:///C:/Users/rishi/OneDrive/Desktop/Dev/IssueAtlas/README.md)**: Clean project overview with placeholder for live `workers.dev` URL, Mermaid architecture diagram, free-tier design notes, and exact commands for `wrangler secret put GITHUB_TOKEN`, `npm run dev`, `npm test`, and `npx wrangler deploy`.

---

## Verification Plan

### Automated Tests
1. Install dependencies and run Vitest unit tests:
   - `npm test` → verifies all tests in `test/github.test.ts` and `test/schemas.test.ts` pass.
2. TypeScript type-checking & production build:
   - `npm run typecheck` (`tsc --noEmit`) → verifies zero TypeScript errors across backend, workflow, frontend, and tests.
   - `npm run build` (`vite build`) → verifies `./dist` static assets compile cleanly with zero bundler warnings/errors.
3. Wrangler dry-run / bundle verification:
   - `npx wrangler deploy --dry-run` → verifies `wrangler.jsonc`, Durable Object SQLite migrations, Workflow bindings, Observability config, and `src/server.ts` bundle cleanly (including `@callable()` decorator compilation).

### Manual Verification (Local / Deployed)
1. Start local runtime with `npm run dev` (requires `npx wrangler login` for remote Workers AI, and optionally `.dev.vars` with `GITHUB_TOKEN`).
2. Test Phase 1: Click `cloudflare/agents` demo button (or paste a GitHub repo URL), verify loading, SQLite caching (`GET /api/issues?agent=<sessionId>&repo=cloudflare/agents` using the browser's `localStorage` `sessionId`), and 6–8 plain-English issue cards rendered in the left pane.
3. Test Phase 2: Click an issue card, verify live 5-step progress bar updates in the right pane, then inspect the `InvestigationReport` (origin files with GitHub links, fix plan citing past issues, full similar issues list, or fallback notice).
4. Test Persistence & Chat Follow-ups: Reload the page, verify saved investigations switcher + chat history persist from SQLite (`GET /api/investigations?agent=<sessionId>`), and ask follow-up questions in chat (e.g., querying saved investigations and cached issues). Also verify a different browser/incognito window receives a distinct `crypto.randomUUID()` `sessionId` with isolated chat and SQLite state.
