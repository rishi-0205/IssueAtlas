import { getAgentByName, routeAgentRequest } from "agents";
import { parseRepoUrl } from "./github";
import { IssueAtlasAgent } from "./agent";
import { IssueInvestigationWorkflow } from "./workflow";

export { IssueAtlasAgent, IssueInvestigationWorkflow };

const AGENT_SESSION_REGEX = /^[A-Za-z0-9._-]{1,128}$/;

function getIssueAtlasStub(env: Env, sessionId: string) {
  return getAgentByName<Env, IssueAtlasAgent>(
    env.IssueAtlasAgent as unknown as DurableObjectNamespace<IssueAtlasAgent>,
    sessionId
  );
}

function validateAgentSessionParam(url: URL): string | null {
  const sessionId = url.searchParams.get("agent")?.trim();
  if (!sessionId || !AGENT_SESSION_REGEX.test(sessionId)) {
    return null;
  }
  return sessionId;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<Response> {
    const agentResponse = await routeAgentRequest(request, env);
    if (agentResponse) {
      return agentResponse;
    }

    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "GET") {
        return Response.json(
          { error: "Method not allowed. Only GET is supported on /api/*." },
          { status: 405 }
        );
      }

      if (url.pathname === "/api/health") {
        return Response.json({ ok: true, service: "issue-atlas" });
      }

      if (url.pathname === "/api/issues") {
        const sessionId = validateAgentSessionParam(url);
        if (!sessionId) {
          return Response.json(
            {
              error:
                "Missing or invalid required query parameter 'agent' (expected sessionId)."
            },
            { status: 400 }
          );
        }

        const repoParam = url.searchParams.get("repo")?.trim();
        if (!repoParam) {
          return Response.json(
            {
              error:
                "Missing required query parameter 'repo' (expected owner/repo or GitHub URL)."
            },
            { status: 400 }
          );
        }

        let fullName: string;
        try {
          fullName = parseRepoUrl(repoParam).fullName;
        } catch (err) {
          return Response.json(
            {
              error: err instanceof Error ? err.message : "Invalid 'repo' parameter."
            },
            { status: 400 }
          );
        }

        const agent = await getIssueAtlasStub(env, sessionId);
        const issues = await agent.queryCachedIssues(fullName);
        return Response.json({ agent: sessionId, repo: fullName, issues });
      }

      if (url.pathname === "/api/investigations") {
        const sessionId = validateAgentSessionParam(url);
        if (!sessionId) {
          return Response.json(
            {
              error:
                "Missing or invalid required query parameter 'agent' (expected sessionId)."
            },
            { status: 400 }
          );
        }

        const repoParam = url.searchParams.get("repo")?.trim();
        let fullName: string | undefined;
        if (repoParam) {
          try {
            fullName = parseRepoUrl(repoParam).fullName;
          } catch (err) {
            return Response.json(
              {
                error: err instanceof Error ? err.message : "Invalid 'repo' parameter."
              },
              { status: 400 }
            );
          }
        }

        const agent = await getIssueAtlasStub(env, sessionId);
        const investigations = await agent.queryInvestigations(fullName);
        return Response.json({
          agent: sessionId,
          repo: fullName ?? null,
          investigations
        });
      }

      return Response.json({ error: "API route not found." }, { status: 404 });
    }

    return env.ASSETS.fetch(request);
  }
};
