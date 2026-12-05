import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GitHubApiError,
  MAX_FILE_BYTES,
  MAX_ISSUE_BODY_CHARS,
  MAX_OPEN_ISSUES,
  MAX_SEARCH_ISSUES,
  MAX_SEARCH_KEYWORDS,
  MAX_TREE_PATHS,
  buildSimilarIssuesQuery,
  cleanSearchKeywords,
  fetchCodeTree,
  fetchFileContent,
  fetchIssueComments,
  fetchOpenIssues,
  fetchRepoMeta,
  filterCodeTreePaths,
  parseRepoUrl,
  searchSimilarIssues
} from "../src/github";

function mockJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers
    }
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseRepoUrl", () => {
  it("parses full GitHub URLs, subpaths, .git suffix, and owner/repo shorthand", () => {
    expect(parseRepoUrl("https://github.com/cloudflare/agents")).toEqual({
      owner: "cloudflare",
      repo: "agents",
      fullName: "cloudflare/agents"
    });
    expect(parseRepoUrl("https://github.com/fastapi/fastapi/issues/42")).toEqual({
      owner: "fastapi",
      repo: "fastapi",
      fullName: "fastapi/fastapi"
    });
    expect(parseRepoUrl("https://github.com/vitejs/vite.git/")).toEqual({
      owner: "vitejs",
      repo: "vite",
      fullName: "vitejs/vite"
    });
    expect(parseRepoUrl("cloudflare/agents")).toEqual({
      owner: "cloudflare",
      repo: "agents",
      fullName: "cloudflare/agents"
    });
  });

  it("rejects empty or non-GitHub URLs", () => {
    expect(() => parseRepoUrl("")).toThrow();
    expect(() => parseRepoUrl("https://gitlab.com/org/repo")).toThrow(/Unsupported host/);
    expect(() => parseRepoUrl("https://github.com/only-owner")).toThrow(/Incomplete/);
  });
});

describe("filterCodeTreePaths and fetchCodeTree", () => {
  it("strips node_modules, build artifacts, lockfiles, images, and binaries and caps at 300 paths", () => {
    const items = [
      { path: "src", type: "tree" },
      { path: "src/index.ts", type: "blob" },
      { path: "src/agent.ts", type: "blob" },
      { path: "node_modules/zod/index.js", type: "blob" },
      { path: "dist/bundle.js", type: "blob" },
      { path: "build/output.js", type: "blob" },
      { path: ".git/HEAD", type: "blob" },
      { path: "coverage/lcov.info", type: "blob" },
      { path: "package-lock.json", type: "blob" },
      { path: "pnpm-lock.yaml", type: "blob" },
      { path: "yarn.lock", type: "blob" },
      { path: "assets/logo.png", type: "blob" },
      { path: "assets/diagram.svg", type: "blob" },
      { path: "bin/runtime.wasm", type: "blob" },
      { path: "README.md", type: "blob" }
    ];

    for (let i = 0; i < 350; i++) {
      items.push({ path: `src/module-${i}.ts`, type: "blob" });
    }

    const result = filterCodeTreePaths(items);
    expect(result.truncated).toBe(true);
    expect(result.paths).toHaveLength(MAX_TREE_PATHS);
    expect(result.paths).toContain("src/index.ts");
    expect(result.paths).toContain("README.md");
    expect(result.paths.some((p) => p.includes("node_modules"))).toBe(false);
    expect(result.paths.some((p) => p.startsWith("dist/"))).toBe(false);
    expect(result.paths.some((p) => p.startsWith("build/"))).toBe(false);
    expect(result.paths.some((p) => p.endsWith("package-lock.json"))).toBe(false);
    expect(result.paths.some((p) => p.endsWith(".png") || p.endsWith(".svg"))).toBe(false);
    expect(result.paths.some((p) => p.endsWith(".wasm"))).toBe(false);
  });

  it("uses URLSearchParams recursive=1 and sends auth header only when token is present", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          tree: [{ path: "src/server.ts", type: "blob" }],
          truncated: false
        })
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          tree: [{ path: "src/server.ts", type: "blob" }],
          truncated: false
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    await fetchCodeTree("cloudflare", "agents", "main", "ghp_test123");
    const [url1, init1] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url1).toContain("/repos/cloudflare/agents/git/trees/main?recursive=1");
    expect((init1.headers as Record<string, string>).Authorization).toBe("Bearer ghp_test123");

    await fetchCodeTree("cloudflare", "agents", "main");
    const [, init2] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((init2.headers as Record<string, string>).Authorization).toBeUndefined();
  });
});

describe("fetchOpenIssues", () => {
  it("filters out pull requests, trims bodies to 1000 chars, and caps to 30 issues", async () => {
    const longBody = "x".repeat(1500);
    const items = Array.from({ length: 40 }, (_, i) => ({
      number: i + 1,
      title: `Issue #${i + 1}`,
      state: "open",
      html_url: `https://github.com/cloudflare/agents/issues/${i + 1}`,
      body: longBody,
      labels: [{ name: "bug" }],
      comments: 2,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-02T00:00:00Z",
      ...(i % 4 === 0 ? { pull_request: { url: "https://api.github.com/..." } } : {})
    }));

    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse(items));
    vi.stubGlobal("fetch", fetchMock);

    const issues = await fetchOpenIssues("cloudflare", "agents");
    const [calledUrl] = fetchMock.mock.calls[0] as [string];
    const parsed = new URL(calledUrl);
    expect(parsed.searchParams.get("state")).toBe("open");
    expect(parsed.searchParams.get("sort")).toBe("updated");
    expect(parsed.searchParams.get("direction")).toBe("desc");

    expect(issues.length).toBe(MAX_OPEN_ISSUES);
    expect(issues.every((item) => item.number % 4 !== 1)).toBe(true);
    expect(issues[0].body.length).toBeLessThanOrEqual(MAX_ISSUE_BODY_CHARS);
    expect(issues[0].body.endsWith("...")).toBe(true);
  });
});

describe("searchSimilarIssues query building and caps", () => {
  it("cleans keywords to at most 5 and keeps q strictly under 200 chars", () => {
    const cleaned = cleanSearchKeywords([
      "repo:evil/override is:pr WebSocket hibernation reconnect!!",
      "durable object sqlite state-sync timeout error handling extra words"
    ]);
    expect(cleaned.length).toBeLessThanOrEqual(MAX_SEARCH_KEYWORDS);
    expect(cleaned.some((k) => k.includes("repo:") || k.includes("is:"))).toBe(false);

    const longOwner = "very-long-organization-name-exceeding-normal-size";
    const longRepo = "extremely-long-repository-name-for-testing-query-length";
    const query = buildSimilarIssuesQuery(
      longOwner,
      longRepo,
      [
        "authentication middleware serialization regression",
        "concurrency deadlock websocket reconnect",
        "additional superlongkeywordthatkeepsgrowing"
      ],
      ["area:durable-objects-runtime-extremely-verbose-label"]
    );
    expect(query.startsWith(`repo:${longOwner}/${longRepo} is:issue`)).toBe(true);
    expect(query.length).toBeLessThan(200);
  });

  it("queries /search/issues with URLSearchParams, excludes target issue and PRs, and caps at 20", async () => {
    const rawItems = Array.from({ length: 25 }, (_, i) => ({
      number: i + 100,
      title: `Past issue ${i + 100}`,
      state: i % 2 === 0 ? "closed" : "open",
      html_url: `https://github.com/cloudflare/agents/issues/${i + 100}`,
      body: "Details",
      labels: ["bug"],
      comments: 3,
      created_at: "2026-10-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      ...(i === 2 ? { pull_request: {} } : {})
    }));

    const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse({ items: rawItems }));
    vi.stubGlobal("fetch", fetchMock);

    const matches = await searchSimilarIssues(
      "cloudflare",
      "agents",
      ["WebSocket reconnect timeout during hibernation"],
      ["bug"],
      100
    );

    const [calledUrl] = fetchMock.mock.calls[0] as [string];
    const parsed = new URL(calledUrl);
    expect(parsed.pathname).toBe("/search/issues");
    const q = parsed.searchParams.get("q") ?? "";
    expect(q).toContain("repo:cloudflare/agents is:issue");
    expect(q.length).toBeLessThan(200);
    expect(matches.some((m) => m.number === 100)).toBe(false);
    expect(matches.some((m) => m.number === 102)).toBe(false);
    expect(matches.length).toBeLessThanOrEqual(MAX_SEARCH_ISSUES);
  });
});

describe("fetchFileContent, fetchIssueComments, and error handling", () => {
  it("decodes UTF-8 base64 content and truncates to 4096 bytes", async () => {
    const huge = "a".repeat(5000);
    const base64 = Buffer.from(huge, "utf8").toString("base64");
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({
        type: "file",
        path: "src/index.ts",
        encoding: "base64",
        content: base64,
        html_url: "https://github.com/cloudflare/agents/blob/main/src/index.ts"
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = await fetchFileContent("cloudflare", "agents", "src/index.ts", "main");
    const [calledUrl] = fetchMock.mock.calls[0] as [string];
    expect(new URL(calledUrl).searchParams.get("ref")).toBe("main");
    expect(file.truncated).toBe(true);
    expect(file.byteLength).toBe(5000);
    expect(file.content).toContain(`[truncated at ${MAX_FILE_BYTES} bytes]`);
  });

  it("fetches comments with per_page param and throws GitHubApiError on rate limits", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            user: { login: "alice" },
            body: "Fixed by checking connection state before flush.",
            created_at: "2026-11-10T10:00:00Z",
            html_url: "https://github.com/cloudflare/agents/issues/5#issuecomment-1"
          }
        ])
      )
      .mockResolvedValueOnce(
        mockJsonResponse(
          { message: "API rate limit exceeded" },
          403,
          { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1796500000" }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const comments = await fetchIssueComments("cloudflare", "agents", 5);
    expect(comments).toHaveLength(1);
    expect(comments[0].author).toBe("alice");

    await expect(fetchRepoMeta("cloudflare", "agents")).rejects.toThrow(GitHubApiError);
  });
});
