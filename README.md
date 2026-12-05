# IssueAtlas

**Live Demo:** https://issue-atlas.rishijc02.workers.dev/  
**Prompt History:** [docs/PROMPTS.md](docs/PROMPTS.md)

IssueAtlas is a developer tool built on the **Cloudflare Agents SDK**, **Durable Objects (SQLite)**, **Cloudflare Workflows (`AgentWorkflow`)**, and **Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`)** that helps developers pick open GitHub issues and trace their likely root cause and fix plan.

## Architecture

```mermaid
flowchart LR
    UI["React + Vite + Tailwind UI<br/>(useAgent + useAgentChat)"]
    Worker["Cloudflare Worker (src/server.ts)<br/>routeAgentRequest + /api/* GET + Static Assets"]
    Agent["IssueAtlasAgent (Durable Object)<br/>AIChatAgent + Embedded SQLite<br/>(repos, issues, investigations)"]
    Workflow["IssueInvestigationWorkflow (AgentWorkflow)<br/>5 Durable Steps + reportProgress()"]
    AI["Workers AI<br/>Llama 3.3 70B FP8 Fast"]
    GH["GitHub REST API<br/>(repos, git trees, issues, search, comments, contents)"]

    UI <-->|"WebSocket RPC & Chat"| Worker
    Worker <--> Agent
    Agent -->|"this.runWorkflow()"| Workflow
    Workflow -->|"reportProgress() & this.agent RPC"| Agent
    Agent --> AI
    Workflow --> AI
    Agent --> GH
    Workflow --> GH
```

## Two-Phase Pipeline

1. **Phase 1 — Fast Repo Load (`IssueAtlasAgent`):**
   - Loads repo metadata, a code-only file tree (capped at 300 paths), and up to 30 open non-PR issues via GitHub REST API.
   - Caches the tree and issues in Durable Object SQLite (`repos` and `issues` tables).
   - Summarizes the top 6–8 open issues in plain English with Llama 3.3 and pushes clickable cards via `this.setState()`.

2. **Phase 2 — Durable Deep Dive (`IssueInvestigationWorkflow`):**
   - Triggered via `@callable() selectIssue(repo, issueNumber)` or chat tool `investigateIssue`, streaming 5 live steps via `this.reportProgress()`:
     1. Combines SQLite cache + `GET /search/issues` (open & closed history, 4–5 cleaned keywords, `< 200` chars `q`), caches new matches, and fetches resolution comments for top 2–3 closed issues (falling back cleanly to cached SQLite issues if search fails or is rate-limited).
     2. Selects 3–5 candidate origin files from the cached code tree using Llama 3.3.
     3. Fetches raw source files truncated to ~4 KB each.
     4. Generates a Zod-validated `InvestigationReport` (with 1 JSON retry), explicitly citing past issues for origin clues vs. solution ideas, listing all similar issues examined, or flagging `used_past_issue_fallback` when relying on direct code analysis.
     5. Persists the report to SQLite (`investigations` table) via `this.agent.saveInvestigation(report)` and syncs state to the UI.

## Setup & Commands

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure GitHub token secret (recommended to avoid GitHub's 60 req/hr unauthenticated cap):**
   ```bash
   npx wrangler secret put GITHUB_TOKEN
   ```
   *(For local dev, optionally copy `.dev.vars.example` to `.dev.vars` and set `GITHUB_TOKEN=...`.)*

3. **Run tests:**
   ```bash
   npm test
   ```

4. **Run locally (Workers AI runs remotely via your logged-in Cloudflare account; run `npx wrangler login` first):**
   ```bash
   npm run dev
   ```

5. **Deploy to Cloudflare Workers:**
   ```bash
   npx wrangler deploy
   ```
   *(Run `npm run build` first if deploying after fresh frontend edits, or run `npm run deploy` which executes `vite build && npx wrangler deploy`.)*

## Planning & Reference Docs

- **Implementation Plans:** [docs/plan/plan-v1.md](docs/plan/plan-v1.md) · [docs/plan/plan-v2.md](docs/plan/plan-v2.md)
- **Agents SDK Reference:** [cloudflare_agents_sdk_docs_summary.md](cloudflare_agents_sdk_docs_summary.md)

