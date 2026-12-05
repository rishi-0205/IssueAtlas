# Cloudflare Agents SDK & AI Infrastructure: The Complete 90-Minute Course

*A complete, skimmable map of everything Cloudflare provides for building AI agents—runtime primitives, models, workflows, tools, harnesses, communication channels, MCP, Code Mode, payments, observability, and deployment—designed to be read in 1–2 hours without missing a single feature.*

*Source documentation: [Cloudflare Agents Docs](https://developers.cloudflare.com/agents/) (current as of December 2026).*

---

## Course Roadmap (~90 Minutes Total)

| Module | Topic | Skim Time | What You'll Understand |
| :--- | :--- | :--- | :--- |
| **Module 1** | Big-Picture Architecture & Mental Model | 10 min | Why Cloudflare runs Agents on Durable Objects instead of stateless serverless functions. |
| **Module 2** | The Core Runtime (`Agent` Class & Durable Objects) | 15 min | Routing, SQLite (`this.sql`), synced state (`this.setState`), WebSockets, `@callable()`, queues, scheduling, and alarms. |
| **Module 3** | Models & AI Infrastructure (`Workers AI` + `AI Gateway`) | 10 min | Unified `createAI()` provider, `@cf/` models, AI Gateway caching/fallbacks, and zero-API-key bindings. |
| **Module 4** | Chat & Communication Channels (`AIChatAgent`, Voice, Email, Slack) | 12 min | `@cloudflare/ai-chat`, `useAgentChat`, resumable streams, 3 tool types, and multi-channel agents. |
| **Module 5** | Workflows & Human-in-the-Loop (HITL) | 12 min | Agents vs. Workflows, `AgentWorkflow`, `this.reportProgress()`, and 3 HITL approval patterns. |
| **Module 6** | Harnesses (`Pi`, `Think`, Coding Harnesses, Durable Recovery) | 10 min | Built-in durable agent loops vs. custom `onChatMessage`, sessions, compaction, and sub-agent RPC. |
| **Module 7** | Tools, Storage, Sandboxes, Code Mode & MCP | 15 min | `AI Search`, Browser, Sandbox Containers vs. **Code Mode** Dynamic Workers, `MCPClientManager`, and Remote MCP servers. |
| **Module 8** | Agentic Payments (`x402` & `MPP`) + Observability | 6 min | Monetizing/paying for HTTP/MCP tools, built-in tracing spans, and diagnostics channels. |
| **Module 9** | Implementation Blueprint (`wrangler.jsonc`, Setup & Testing) | 10 min | Minimal working setup, config bindings, SQLite migrations, and how to map this to your Cloudflare assignment. |

---

## Module 1: Big-Picture Architecture & Mental Model (~10 min)

Traditional serverless functions (AWS Lambda, stateless Cloudflare Workers) are bad fits for AI agents because they lose memory between requests, drop WebSocket streams on timeouts, and need external databases/queues just to track a conversation.

Cloudflare solves this by making **every Agent instance a [Durable Object](https://developers.cloudflare.com/agents/agent-class/internals/)**: a globally addressable, single-threaded compute unit with its own **embedded SQLite database**, **persistent WebSocket connections**, **built-in scheduler/alarms**, and **automatic hibernation** (you don't pay while it sleeps, and it wakes instantly on the next message or alarm).

### The 4-Layer Cloudflare Agents Architecture

```mermaid
flowchart TB
    Channels["1. Communication Channels (Chat, Voice, Email, Slack, Webhooks)"]
    Runtime["2. Durable Object Runtime (Agent Class + Lifecycle + SQLite + WebSockets + Queue + Scheduler)"]
    Harness["3. Agent Harness / Loop (AIChatAgent, Think, Pi, OpenCode, Custom)"]
    Models["Models (Workers AI + AI Gateway)"]
    Tools["4. Tools & Extensions (Workflows, AI Search, Code Mode, Sandbox Container, Browser, MCP, x402/MPP)"]

    Channels --> Runtime
    Runtime --> Harness
    Harness --> Models
    Harness --> Tools
    Tools --> Runtime
```

**Core mental model (compare to your existing stack):**
- **Durable Object (`Agent`)** ≈ A dedicated micro-server per user/session/room (like a stateful FastAPI + Redis + SQLite + Socket.IO server bundled into one isolated actor).
- **Cloudflare Workflows (`AgentWorkflow`)** ≈ Durable, multi-step background jobs with automatic retries and sleep/wait states (like Temporal or BullMQ+ARQ on steroids).
- **Workers AI (`env.AI`)** ≈ Hosted GPU inference (Llama 3.3, embeddings, Whisper STT) bound directly to your Worker with zero API keys.
- **AI Gateway** ≈ Proxy/router in front of Workers AI, OpenAI, Anthropic, and Gemini for caching, logging, fallbacks, and Unified Billing.

---

## Module 2: The Core Runtime (`Agent` Class & Durable Objects) (~15 min)

Every agent inherits from `Agent` (from the `agents` npm package), which wraps `partyserver` on top of Cloudflare's native `DurableObject` ([Agent Class Internals](https://developers.cloudflare.com/agents/agent-class/internals/)).

### Everything Built Into the Base `Agent` Class

| Primitive | Key API | What It Does | When to Use It |
| :--- | :--- | :--- | :--- |
| **Routing** | `routeAgentRequest(request, env)` | Routes `/agents/:agent/:name` automatically to the matching named Durable Object instance. Supports custom routing & auth hooks. | Entry point in your Worker `fetch()` handler. |
| **Synced JSON State** | `this.state` / `this.setState(next)` | Persists a JSON state object and **automatically broadcasts updates to all connected WebSocket clients** via `onStateUpdate`. | UI-synced state (active workflow step, user settings, dashboard data). |
| **Embedded SQLite** | ``this.sql`SELECT ...` `` | Full relational SQLite database co-located inside each Durable Object instance (zero network latency). | Structured domain tables, search history, extracted records, audit logs. |
| **WebSockets & HTTP/SSE** | `onConnect`, `onMessage`, `onRequest` | Persistent bidirectional WebSockets (including read-only connections) + standard HTTP/SSE endpoints. | Live chat, voice streaming, real-time collaborative UIs. |
| **Callable RPC Methods** | `@callable()` decorator | Exposes server-side TypeScript methods that clients or other Agents can invoke directly over WebSocket/RPC. | Triggering actions, querying SQLite, starting workflows from React. |
| **FIFO Task Queue** | `this.queue("method", payload, { retry })` | SQLite-backed FIFO queue (`cf_agents_queues`) with automatic exponential-backoff retries (`dequeue`, `getQueues`) ([Queue Tasks Docs](https://developers.cloudflare.com/agents/agent-class/queue-tasks/)). | Fast, ordered background tasks inside the Agent that must survive restarts. |
| **Scheduler & Alarms** | `this.schedule(when, "method", payload)` | Runs a method after a delay (seconds), at a specific `Date`, or on a **cron expression** ([Schedule Tasks Docs](https://developers.cloudflare.com/agents/agent-class/schedule-tasks/)). | Periodic digests, follow-up reminders, polling external APIs. |
| **Lifecycle & Keep-Alive** | `onStart`, `this.keepAlive()`, `this.destroy()`, `getCurrentAgent()` | Hooks for startup, preventing eviction during long work, tearing down an instance, and accessing agent context inside helper functions. | Managing setup, cleanup, and long-running operations. |
| **Capabilities (`.use()`)** | Modular capability plugins | Attach composable capabilities (WebSockets, State, Scheduler, `MCPClientManager`, Streams, Sessions) to a Durable Object Lifecycle. | Building custom/lightweight agents without pulling in everything. |
| **Sub-Agents & Fibers** | Sub-agent RPC & durable fibers | One Agent can call another Agent over RPC, and durable fibers let interrupted turns resume cleanly after Durable Object eviction. | Multi-agent orchestration (e.g., coordinator agent calling specialist agents). |

### Queue vs. Schedule vs. Workflows (Quick Decision Rule)
- Use **`this.queue()`** when you want short, ordered FIFO tasks executed ASAP inside the same Agent.
- Use **`this.schedule()`** when you need time-based triggers (in 10 minutes, next Tuesday, or cron `0 9 * * *`).
- Use **Cloudflare Workflows (`AgentWorkflow`)** when a multi-step pipeline needs step-level persistence, long retries, or multi-hour/multi-day human approval pauses.

---

## Module 3: Models & AI Infrastructure (`Workers AI` + `AI Gateway`) (~10 min)

Cloudflare provides a single unified factory—`createAI({ binding: this.env.AI })` from `agents/models/ai-sdk` (or `agents/models/pi-ai` for Pi)—that works identically across **Workers AI** and **AI Gateway** ([Models Docs](https://developers.cloudflare.com/agents/models/)).

### The 4 Ways to Pick a Model Through One Binding

```ts
import { createAI } from "agents/models/ai-sdk";

const ai = createAI({ binding: this.env.AI });

// 1. Workers AI (runs natively on Cloudflare GPUs, zero vendor API keys)
ai("@cf/meta/llama-3.3-70b-instruct-fp8-fast");

// 2. AI Gateway Catalog (routes to external vendors via Unified Billing or stored BYOK keys)
ai("anthropic/claude-opus-5.5");

// 3. AI Gateway Dynamic Route (configured in Cloudflare dashboard for A/B or cost routing)
ai("dynamic/support");

// 4. Native vendor model object routed through AI Gateway
ai(anthropic("claude-opus-5.5"));
```

### What You Get Automatically Through AI Gateway
- **Zero vendor keys in Worker code:** Credentials live in AI Gateway (BYOK) or Cloudflare Unified Billing.
- **Built-in Fallbacks:** Pass an ordered list of models (mixing Workers AI + external catalog models) so if model #1 fails before producing output, it falls back automatically.
- **Response Caching & Rate Limiting:** Cache identical prompts (`cacheTtl`), set timeouts/retries, and inspect gateway log IDs + cache status on every response.
- **Automatic Stream Resume:** Streams routed through the binding resume automatically after a dropped connection.

---

## Module 4: Chat & Communication Channels (~12 min)

Cloudflare Agents aren't limited to web chat—the SDK ships first-class channels for **Chat, Voice, Email, Slack, and Webhooks** ([Agents Docs](https://developers.cloudflare.com/agents/)).

### 1. Chat Agents (`@cloudflare/ai-chat`)
The fastest way to build a production chat app is extending **`AIChatAgent`** on the server and using **`useAgentChat`** on the React frontend ([Chat Agents Docs](https://developers.cloudflare.com/agents/agent-class/communication-channels/chat/chat-agents/)).

**Out-of-the-box features you don't have to build yourself:**
- **Automatic SQLite message persistence** (survives browser refreshes and DO restarts).
- **Resumable streaming** (if a user disconnects mid-generation, reconnecting resumes the stream cleanly without losing tokens).
- **Multi-tab real-time sync** via WebSockets.
- **Typed Data Parts** (attach structured JSON like citations, progress bars, or token usage alongside streamed text).
- **Row-size protection** (automatic compaction when messages grow near SQLite row limits).

### 2. The 3 Tool Types in Cloudflare Chat Agents
From Cloudflare's [Chat Agent Example](https://developers.cloudflare.com/agents/examples/chat-agent/):
1. **Server-side automatic tools:** Execute directly inside the Durable Object (e.g., querying SQLite, calling an API, kicking off a Workflow).
2. **Client-side tools:** Execute in the user's browser (e.g., reading browser timezone, DOM state, or local camera/mic) and send the result back to the LLM.
3. **Human-in-the-loop (approval-gated) tools:** Pause before sensitive actions (e.g., deleting a record, sending an email, spending money) and render an Approve/Reject UI in the client before executing.

### 3. Other Channels
- **Voice Agents:** Real-time audio pipelines connecting browser/WebRTC (Cloudflare Realtime) with STT (e.g., Workers AI Whisper), LLM streaming, and TTS.
- **Email Agents:** Handle inbound emails directly in an Agent via Cloudflare Email Routing (`onEmail`) and reply with context from SQLite state.
- **Slack & Messenger Agents:** Native webhook/Chat SDK integrations for Slack bots and external messaging platforms.
- **Webhooks & Push Notifications:** Receive external webhooks (`onRequest`), enqueue durable work, and push updates to connected clients.

---

## Module 5: Workflows & Human-in-the-Loop (HITL) (~12 min)

### Agents vs. Workflows: When to Use Which
Cloudflare's [Using Agents with Workflows](https://developers.cloudflare.com/agents/concepts/workflows/) guide gives a crystal-clear split:

| Dimension | Agent (Durable Object) | Cloudflare Workflow (`AgentWorkflow`) |
| :--- | :--- | :--- |
| **Execution model** | Long-lived actor that wakes on events | Run-to-completion multi-step pipeline |
| **Real-time comms** | WebSockets & HTTP streaming | No direct client sockets (talks *through* the Agent) |
| **State persistence** | Built-in SQLite + JSON state | Step-level durable persistence (`step.do(...)`) |
| **Failure handling** | App-defined / queue retries | Automatic step retries & crash recovery |
| **Best for** | Interactive chat, quick APIs, live UI sync | Data pipelines, report generation, long-running multi-step jobs, multi-day approvals |

### Bidirectional Agent ↔ Workflow Communication
Using **`AgentWorkflow`** (imported from `agents/workflows`), a Workflow and its parent Agent talk cleanly in both directions:
- **Agent → Workflow:** Trigger a workflow run from a tool or `@callable()` method.
- **Workflow → Agent (RPC):** Call typed methods on the parent Agent via `this.agent`.
- **Workflow → Agent (Live Progress):** Call `this.reportProgress({ step, pct, message })` inside workflow steps—triggering callbacks on the Agent that broadcast live progress to the user's browser via WebSocket.

### The 3 Human-in-the-Loop (HITL) Patterns
From Cloudflare's [Human-in-the-Loop Patterns](https://developers.cloudflare.com/agents/concepts/agentic-patterns/human-in-the-loop/):

| Pattern | Layer | Typical Wait | Key API |
| :--- | :--- | :--- | :--- |
| **Workflow Approval** | Durable multi-step task/tool | Minutes to **months/years** (sleeps with zero compute cost) | `waitForApproval()` |
| **Code Mode Approval** | Connector call inside LLM-generated code | Until configured expiry | `requiresApproval`, `approve()`, `reject()` |
| **MCP Elicitation** | MCP server asking the Agent client for user input | Minutes | `configureElicitationHandlers()` |

---

## Module 6: Agent Harnesses (`Pi`, `Think`, & Coding Harnesses) (~10 min)

In Cloudflare's terminology, a **Harness** is the engine that runs the agentic loop: calling models, executing tools, managing context/sessions, handling approvals, and recovering if the Durable Object is evicted mid-turn.

- **Custom / `AIChatAgent`:** You write `onChatMessage()` using Vercel AI SDK (`streamText`) for full control—best for custom apps and fast-track assignments.
- **`Think` (`@cloudflare/think`, Experimental):** Cloudflare's opinionated framework where you override clean hooks (`getModel()`, `getSystemPrompt()`, `getTools()`, `beforeTurn`, `beforeStep`, `onStepEnd`) instead of writing the loop yourself ([Think Docs](https://developers.cloudflare.com/agents/harnesses/think/)). Includes built-in **recovery fibers**, **idempotent programmatic turn submission** (`runTurn({ mode: "submit", idempotencyKey })`), **context blocks**, **session compaction**, **Skills (`getSkills()`)**, and automatic tracing.
- **`Pi` Harness (`@earendil-works/pi-durable`):** Runs the durable Pi agent loop inside a Durable Object using the Lifecycle job queue so long-running loops survive eviction seamlessly ([Agents Overview](https://developers.cloudflare.com/agents/)).
- **Coding Harnesses:** Built-in integrations/patterns for running **OpenCode**, **Nanocode**, **Claude Code**, **Codex**, **Exo**, and **Self-modifying** agents on Cloudflare's durable runtime.

---

## Module 7: Tools, Storage, Sandboxes, Code Mode & MCP (~15 min)

This is where Cloudflare's ecosystem really shines—almost every tool an agent needs is a native binding.

### 1. Managed Retrieval: `AI Search` (AutoRAG)
Instead of manually building chunking + embedding + vector DB pipelines, bind **`AI Search`** (`ai_search_namespaces` in `wrangler.jsonc`) to index an **R2 bucket, website, or uploaded files** automatically ([AI Search Docs](https://developers.cloudflare.com/agents/tools/ai-search/)):
- `this.env.AI_SEARCH.get("my-instance").search({ messages })` → returns retrieved chunks.
- `.chatCompletions({ messages, model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" })` → retrieves + generates in one call.
*(You can also still use **Vectorize** + **R2** + **D1** + **KV** directly if you want custom retrieval logic like hybrid semantic + lexical re-ranking.)*

### 2. Code Execution: **Code Mode** vs. **Sandbox Containers**
This is a signature Cloudflare concept—know the difference!

| Feature | **Code Mode** ([Code Mode Docs](https://developers.cloudflare.com/agents/tools/codemode/)) | **Sandbox** ([Sandbox Docs](https://developers.cloudflare.com/agents/tools/sandbox/)) |
| :--- | :--- | :--- |
| **Runtime** | **Dynamic Worker** (V8 isolate — millisecond cold start) | **Cloudflare Container** (isolated Linux VM via `this.ctx.container`) |
| **What it does** | LLM writes JS/TS that calls *your* typed connectors/MCP/OpenAPI methods, composes multiple steps, and returns only the final result (keeping huge tool schemas & intermediate data out of the LLM context). | Gives the agent a real Bash shell, compilers, package managers, and a persistent filesystem across turns—isolated from the Agent's env/secrets. |
| **Use when** | Calling APIs, chaining 5–20 tool calls efficiently, or exposing an entire OpenAPI/MCP surface in ~1,000 tokens. | Running `git`, `pytest`, Python scripts, builds, or untrusted shell commands. |

### 3. Other Native Tools
- **File System / Cloudflare Computer:** Durable workspace filesystem + code execution attached to an agent.
- **Browser Rendering (Browser Agent):** Headless browser automation directly from an Agent.
- **Web Fetch & Web Search:** Built-in tools for fetching pages and searching the web.

### 4. Model Context Protocol (MCP)
Cloudflare is one of the biggest MCP hosts in production:
- **As an MCP Client (`MCPClientManager`):** Connect your Agent to external remote MCP servers, handle OAuth flows automatically, and support MCP elicitation.
- **As a Remote MCP Server:** Deploy stateful remote MCP servers backed by Durable Objects + OAuth (`McpAgent`).
- **Code Mode MCP Server ([Docs](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/)):** Exposes a single code-execution tool to *any* MCP client, executing model-written JS in an isolated Worker so large APIs don't blow up client context windows.

---

## Module 8: Agentic Payments & Observability (~6 min)

### 1. Agentic Payments (`x402` & `MPP`)
Cloudflare's Agents SDK natively supports machine-to-machine payments ([Observability & Nav Docs](https://developers.cloudflare.com/agents/runtime/observability/)):
- **`x402` (HTTP 402 Payment Required):** Charge for HTTP endpoints or individual MCP tool calls, or let your Agent pay for external x402-gated APIs/tools automatically.
- **`MPP` (Machine Payments Protocol):** Accept or initiate automated agent payments directly from the Agents SDK.

### 2. Observability (Tracing & Diagnostics)
Enable end-to-end distributed tracing in `wrangler.jsonc` with zero extra libraries ([Think / Observability Docs](https://developers.cloudflare.com/agents/runtime/observability/)):
```jsonc
{
  "observability": {
    "traces": { "enabled": true }
  }
}
```
This automatically emits structured spans (`invoke_agent`, `chat`, `execute_tool`, `tool_approval`) to Workers Observability, and Agents also publish structured events over **Diagnostics channels** for state changes, schedules, and MCP connections.

---

## Module 9: Implementation Blueprint & Your Fast-Track Assignment (~10 min)

### Minimal `wrangler.jsonc` Wiring Everything Together
Here is the exact configuration shape for an Agent using **Workers AI + Durable Object SQLite + Cloudflare Workflows + Observability**:

```jsonc
{
  "$schema": "./node_modules/wrangler/config-schema.json",
  "name": "cf-ai-repo-triage",
  "main": "src/server.ts",
  "compatibility_date": "2026-12-04",
  "compatibility_flags": ["nodejs_compat"],
  "ai": { "binding": "AI" },
  "observability": { "traces": { "enabled": true } },
  "durable_objects": {
    "bindings": [{ "name": "TriageAgent", "class_name": "TriageAgent" }]
  },
  "migrations": [
    { "tag": "v1", "new_sqlite_classes": ["TriageAgent"] }
  ],
  "workflows": [
    { "name": "triage-workflow", "binding": "TRIAGE_WORKFLOW", "class_name": "TriageWorkflow" }
  ]
}
```

### Core Server Pattern (`src/server.ts`)

```ts
import { AIChatAgent } from "@cloudflare/ai-chat";
import { routeAgentRequest, callable } from "agents";
import { createAI } from "agents/models/ai-sdk";
import { streamText, convertToModelMessages, tool } from "ai";
import { z } from "zod";

export class TriageAgent extends AIChatAgent<Env, { activeRunId?: string }> {
  onStart() {
    // Embedded SQLite table inside this Durable Object
    this.sql`CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`;
  }

  async onChatMessage() {
    const ai = createAI({ binding: this.env.AI });
    const result = streamText({
      model: ai("@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
      messages: await convertToModelMessages(this.messages),
      tools: {
        startTriage: tool({
          description: "Start a durable multi-step triage workflow for a GitHub repo",
          inputSchema: z.object({ repoUrl: z.string().url() }),
          execute: async ({ repoUrl }) => {
            const instance = await this.env.TRIAGE_WORKFLOW.create({
              params: { repoUrl, agentId: this.name }
            });
            this.setState({ activeRunId: instance.id });
            return { runId: instance.id, status: "started" };
          }
        })
      }
    });
    return result.toUIMessageStreamResponse();
  }

  @callable()
  listReports() {
    return this.sql`SELECT * FROM reports ORDER BY created_at DESC LIMIT 20`;
  }
}

export default {
  async fetch(request: Request, env: Env) {
    return (await routeAgentRequest(request, env)) ?? new Response("Not found", { status: 404 });
  }
};
```

### Quick CLI Workflow & Testing
1. **Scaffold:** `npm create cloudflare@latest cf-ai-repo-triage` → select "Hello World" Worker.
2. **Install SDK:** `npm install agents @cloudflare/ai-chat ai @ai-sdk/provider zod`
3. **Generate Env types:** `npx wrangler types`
4. **Run locally:** `npm run dev` (`wrangler dev` runs Workers, Durable Objects, SQLite, and Workflows locally; Workers AI runs remotely via your Cloudflare account).
5. **Test:** Use Vitest with `@cloudflare/vitest-pool-workers` to test Durable Object SQLite queries, tool schemas, and route handlers cleanly.
6. **Deploy live:** `npx wrangler deploy` → instant `https://cf-ai-repo-triage.<your-subdomain>.workers.dev` URL to put at the top of your `README.md`.
