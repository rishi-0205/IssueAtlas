# IssueAtlas — Prompt History

Full verbatim prompts used to research, design, build, debug, and deploy **IssueAtlas**.

---

## 1. Cloudflare Agents SDK & Infrastructure Reference Course (on Gemini Tasks -> web interface)

**Prompt:**
````text
Do through this doc:
https://developers.cloudflare.com/agents/




Go through it complete and create me a complete course to learn cloudflare's agent sdk, infrastructure, etc.

Do not miss a single thing but still make sure it isn't so long it takes me 5 days.

I should be able to skim it under and hour or two and still not miss anything.


I focus here is to understand everything that cloudflare provides and slightly on implementation
````

**Output:** [`cloudflare_agents_sdk_docs_summary.md`](../cloudflare_agents_sdk_docs_summary.md)

---

## 2. Initial Architecture & Implementation Plan (`/plan` in Antigravity)

**Prompt:**
````text
/plan 


I want to build a developer tool called IssueAtlas on Cloudflare using the Cloudflare Agents SDK. I've attached a reference doc covering the current Agents SDK APIs, so follow those patterns closely.

What the app does:
A developer pastes any public GitHub repo URL, and the app fetches the top open issues and explains them in short, plain English so it's easy to pick one. When the user clicks an issue (or asks to investigate it in chat), the app digs into the codebase to figure out where the issue likely comes from and how to fix it. It should check similar open and closed issues across both our cached issues and the repo's full history, and explicitly cite which past issue gave a clue about the bug's location and which solved issue inspired the fix, plus show a full list of similar past issues whether they were used or not. If no past issues help, it should still analyze the repo tree and source files directly to suggest likely files and a fix plan, and flag that it fell back to direct code analysis.

Two-phase flow:

Phase 1 (fast repo load inside IssueAtlasAgent):
1. User pastes a GitHub repo link (or clicks one of 3 sample repo buttons, starting with cloudflare/agents) in the chat UI. Chat input only, no voice input.
2. IssueAtlasAgent (a Durable Object extending AIChatAgent) calls the GitHub REST API using GITHUB_TOKEN to grab repo metadata, a filtered code-only file tree, and the latest ~30 open issues (filtering out PRs via !item.pull_request).
3. The agent caches the repo tree and open issues in its embedded SQLite database (this.sql), uses Llama 3.3 on Workers AI to summarize the top 6 to 8 open issues in plain English, and pushes them to the frontend via this.setState() as clickable cards.

Phase 2 (deep-dive via IssueInvestigationWorkflow):
1. User selects an issue. The frontend calls a @callable() selectIssue(repo, issueNumber) method on IssueAtlasAgent, which kicks off IssueInvestigationWorkflow (extending AgentWorkflow).
2. The workflow runs 5 durable steps and streams live progress updates back to the UI with this.reportProgress():
   - Step 1: Combine the cached issues in SQLite with a fresh keyword and label search via GitHub's Search Issues API (GET /search/issues using URLSearchParams for q=repo:{owner}/{repo} is:issue ... across both open and closed history), deduplicating by issue number so we don't miss older solved issues. Rank the top matches, cache any newly found issues in SQLite, and fetch issue comments from GitHub for the top 2 to 3 similar closed issues to see how they were solved.
   - Step 2: Send the issue, the cached code tree, and any file clues from similar issues to Llama 3.3 to pick the top 3 to 5 candidate file paths where the issue probably originates.
   - Step 3: Fetch those 3 to 5 raw files from GitHub, truncating each to around 4 KB (or relevant snippets) so we stay well within free-tier memory and token limits.
   - Step 4: Call Llama 3.3 to generate a Zod-validated InvestigationReport (root cause summary, candidate origin files with reasons and GitHub links, step-by-step fix plan citing past issues for origin vs solution, and the full list of similar past issues). Retry once if JSON validation fails.
   - Step 5: Save the report into IssueAtlasAgent's SQLite investigations table via this.agent.saveInvestigation(report) and sync it to the UI with this.setState().
3. After that, the user can ask follow-up questions in chat across reloads, and the agent can query its SQLite tables (issues and investigations) through tools.

Stack, API conventions, and free-tier rules:
This has to run completely on Cloudflare's Workers Free plan, so use SQLite-backed Durable Objects (new_sqlite_classes: ["IssueAtlasAgent"] in wrangler.jsonc) and do not use Vectorize or KV-backed Durable Objects. Keep synchronous JS work light so we stay under the 10 ms CPU limit per invocation: cap the file tree to ~300 code paths, cap Phase 1 open issues to ~30, cap Phase 2 search results to ~20 open/closed matches, trim issue bodies to ~1,000 chars, and truncate fetched source files to ~4 KB each.

- API parameter convention: Use WebSocket RPC (@callable() methods) for frontend-to-agent actions. For all GitHub REST GET calls, build query parameters cleanly with URLSearchParams, and for any HTTP GET endpoints we expose on our Worker (such as reading cached issues or saved investigations), read required parameters from URL query params (new URL(request.url).searchParams) with clean validation.
- Frontend: React + Vite + Tailwind served via Workers Static Assets (assets directory ./dist in wrangler.jsonc). Use useAgentChat from @cloudflare/ai-chat/react and useAgent from agents/react. Text chat and clickable UI only (no voice).
- LLM: Llama 3.3 on Workers AI (@cf/meta/llama-3.3-70b-instruct-fp8-fast) using createAI({ binding: this.env.AI }) from agents/models/ai-sdk. No external LLM keys.
- External API: Only GitHub REST API (api.github.com) with GITHUB_TOKEN as a Worker Secret via wrangler secret put GITHUB_TOKEN (fall back to unauthenticated requests if missing locally).
- Turn on Workers Observability traces in wrangler.jsonc.

Backend TypeScript modules to write:
1. src/github.ts: GitHub REST wrapper with 6 functions (all using URLSearchParams for query params) plus clean rate-limit/error handling:
   - fetchRepoMeta(owner, repo) for metadata and default branch
   - fetchCodeTree(owner, repo, branch) for recursive file tree stripped of node_modules, lockfiles, dist, build, images, and binaries (capped to ~300 paths)
   - fetchOpenIssues(owner, repo) for latest ~30 open issues, filtering out PRs (!item.pull_request), with trimmed bodies
   - searchSimilarIssues(owner, repo, keywords, labels, excludeNumber) using GET /search/issues across the repo's full open and closed issue history (capped to ~20 matches)
   - fetchIssueComments(owner, repo, issueNumber) for resolution context on the top 2 to 3 similar closed issues
   - fetchFileContent(owner, repo, path, branch) for decoded raw file content truncated to ~4 KB
2. src/schemas.ts: Zod schemas for the Phase 1 issue summaries (number, title, url, plain_english_summary, difficulty, why_it_matters) and the Phase 2 InvestigationReport (repo, issue_number, issue_title, issue_url, root_cause_summary, origin_files with path/github_url/reason/cited_issue_numbers, fix_plan with step/details/cited_issue_numbers, similar_issues with number/title/state/url/used_for/how_it_was_solved, and used_past_issue_fallback boolean).
3. src/agent.ts: IssueAtlasAgent extending AIChatAgent. Create 3 SQLite tables in onStart() (repos, issues, investigations). Wire up onChatMessage with Llama 3.3 and tools (loadRepo, investigateIssue, searchSavedInvestigations), expose @callable() methods (loadRepo, selectIssue, saveInvestigation, listInvestigations), and sync activeRepo, topIssues, workflowStatus, activeReport, and savedInvestigations via this.setState().
4. src/workflow.ts: IssueInvestigationWorkflow extending AgentWorkflow implementing the 5 steps above with this.reportProgress() at each step and this.agent.saveInvestigation(report) at the end.
5. src/server.ts: Worker entry point exporting IssueAtlasAgent, IssueInvestigationWorkflow, and default fetch routing via routeAgentRequest (plus any clean URL-param GET endpoints if needed).

Frontend layout:
Keep it as a clean two-pane developer UI. On the left: repo URL input, 3 one-click demo buttons (cloudflare/agents, fastapi/fastapi, vitejs/vite), clickable Phase 1 issue cards, and the chat input box. On the right: a live 5-step workflow progress bar while Phase 2 runs, the structured Investigation Report with clickable GitHub file and issue links (clearly showing which past issues gave origin clues vs solution ideas vs general similar issues), and a switcher for saved past investigations from SQLite.

Testing and docs:
Add a small Vitest test suite covering github.ts (tree filtering, PR filtering, search query building, file truncation) and schemas.ts (Zod validation on valid and malformed payloads). Save each iteration of the implementation plan in docs/plan/ (plan-v1.md, plan-v2.md, etc.) and maintain a PROMPTS.md file at the repo root logging our prompts. Keep README.md clean with a placeholder for the live workers.dev URL, a short architecture diagram, and commands for wrangler secret put GITHUB_TOKEN, npm run dev, and npx wrangler deploy.
````

**Output:** [Implementation Plan v1](./plan/plan-v1.md)

---

## 3. Plan Refinements & Approval (Antigravity)

**Prompt:**
````text
The review points are fine but fix these three point in the plan first:
1. Don't hardcode agent="default". Generate a sessionId with crypto.randomUUID(), store it in localStorage, and pass that as the Durable Object instance name in useAgent (and as ?agent=<sessionId> on the /api/* calls). Otherwise anyone opening the deployed URL will end up sharing the same chat and SQLite state.

2. In searchSimilarIssues, stick to 4 or 5 cleaned keywords and keep total q under 200 chars so GitHub doesn't throw a 256-char 422 error. If /search/issues fails or gets rate limited, catch it and just fall back to the cached SQLite issues instead of failing Step 1.

3. Also set changeOrigin: true on Vite's /agents WebSocket proxy.
````

*(Followed by plan approval to proceed with implementation.)*

**Output:** [Implementation Plan v2 (Approved)](./plan/plan-v2.md)

---

## 4. Fix Llama 3.3 Output Token Truncation & Workflow Retries (Antigravity)

**Prompt:**
````text
I ran the app locally and the WebSocket + Durable Object connection works, but the workflow is failing in src/workflow.ts at generateValidatedJson with "Unterminated JSON structure in model output" (and Cloudflare Workflows retried it 6 times).

Looks like Llama 3.3 is getting cut off mid-JSON because of Workers AI's low default max tokens. Can you fix this:

1. In src/workflow.ts (and anywhere else we call Llama 3.3 for JSON), explicitly pass a higher output token limit (2048 tokens). Double check the installed "ai" package version in package.json so we use the right parameter name (maxOutputTokens vs maxTokens) and it doesn't get silently ignored.
2. Log finishReason and the last 200 chars of the raw model text whenever JSON parsing fails so we can see why it broke.
3. Tighten the Step 4 prompt so the model keeps explanations concise (2-3 sentences each, max 5 similar issues) and outputs raw JSON only without markdown fences.
4. On the LLM step.do calls in the workflow, set retries: { limit: 1, delay: "5 seconds" } so a failed generation doesn't retry 5 times and burn through the daily Workers AI free tier.
````

**Output:** Updated [`src/workflow.ts`](../src/workflow.ts) and [`src/agent.ts`](../src/agent.ts) with `maxOutputTokens: 2048`, `finishReason` + raw-text tail logging, concise raw-JSON prompts, and `retries: { limit: 1, delay: "5 seconds" }` on LLM `step.do` calls.

---

## 5. Production Deployment & Documentation Link Updates

**Prompt:**
````text
Build is complete.

We need to update the readme.

This is the deployed link: https://issue-atlas.rishijc02.workers.dev/
````

**Output:** Updated [`README.md`](../README.md) with live deployment URL (`https://issue-atlas.rishijc02.workers.dev/`) and links to prompt history & implementation plans.
