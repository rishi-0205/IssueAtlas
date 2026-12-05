export const MAX_TREE_PATHS = 300;
export const MAX_OPEN_ISSUES = 30;
export const MAX_SEARCH_ISSUES = 20;
export const MAX_ISSUE_BODY_CHARS = 1000;
export const MAX_FILE_BYTES = 4096;
export const MAX_SEARCH_KEYWORDS = 5;
export const MAX_SEARCH_QUERY_CHARS = 195;

const GITHUB_API_BASE = "https://api.github.com";

const EXCLUDED_DIR_SEGMENTS = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".cache",
  ".wrangler",
  "coverage",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "out"
]);

const EXCLUDED_FILENAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
  "cargo.lock",
  "poetry.lock",
  "pipfile.lock",
  "composer.lock",
  "gemfile.lock",
  "go.sum",
  "uv.lock",
  ".ds_store",
  "thumbs.db"
]);

const EXCLUDED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".svg",
  ".bmp",
  ".tiff",
  ".avif",
  ".mp4",
  ".mov",
  ".webm",
  ".mp3",
  ".wav",
  ".ogg",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".bin",
  ".dat",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".pyc",
  ".class",
  ".jar",
  ".map",
  ".min.js",
  ".min.css"
]);

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "when",
  "where",
  "what",
  "which",
  "does",
  "not",
  "into",
  "have",
  "has",
  "had",
  "been",
  "are",
  "was",
  "were",
  "will",
  "can",
  "could",
  "should",
  "would",
  "about",
  "after",
  "before",
  "using",
  "used",
  "uses",
  "also",
  "just",
  "only",
  "some",
  "more",
  "than",
  "then",
  "there",
  "their",
  "them",
  "they",
  "your",
  "our",
  "repo",
  "issue",
  "issues",
  "bug",
  "feature",
  "request"
]);

export class GitHubApiError extends Error {
  status: number;
  rateLimitRemaining?: number;
  rateLimitReset?: string;

  constructor(
    message: string,
    status: number,
    rateLimitRemaining?: number,
    rateLimitReset?: string
  ) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.rateLimitRemaining = rateLimitRemaining;
    this.rateLimitReset = rateLimitReset;
  }
}

export interface ParsedRepo {
  owner: string;
  repo: string;
  fullName: string;
}

export interface GitHubRepoMeta {
  owner: string;
  repo: string;
  fullName: string;
  defaultBranch: string;
  description: string | null;
  stars: number;
  url: string;
}

export interface GitHubTreeItem {
  path: string;
  type: string;
  size?: number;
}

export interface GitHubCodeTreeResult {
  paths: string[];
  truncated: boolean;
}

export interface GitHubIssueItem {
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
  body: string;
  labels: string[];
  comments_count: number;
  created_at: string;
  updated_at: string;
}

export interface GitHubIssueComment {
  author: string;
  body: string;
  created_at: string;
  url: string;
}

export interface GitHubFileContent {
  path: string;
  github_url: string;
  content: string;
  truncated: boolean;
  byteLength: number;
}

export function parseRepoUrl(input: string): ParsedRepo {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("Repository URL or owner/repo slug is required.");
  }

  let owner = "";
  let repo = "";

  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    const [o, r] = trimmed.split("/");
    owner = o;
    repo = r.replace(/\.git$/i, "");
  } else {
    let url: URL;
    try {
      const normalized = trimmed.startsWith("http")
        ? trimmed
        : `https://${trimmed}`;
      url = new URL(normalized);
    } catch {
      throw new Error(
        `Invalid GitHub repository URL: "${input}". Expected https://github.com/owner/repo or owner/repo.`
      );
    }

    if (!/^(?:www\.)?github\.com$/i.test(url.hostname)) {
      throw new Error(
        `Unsupported host "${url.hostname}". Only public github.com repositories are supported.`
      );
    }

    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length < 2) {
      throw new Error(
        `Incomplete GitHub repository path in "${input}". Expected https://github.com/owner/repo.`
      );
    }

    owner = segments[0];
    repo = segments[1].replace(/\.git$/i, "");
  }

  const validSegment = /^[A-Za-z0-9_.-]+$/;
  if (!validSegment.test(owner) || !validSegment.test(repo) || repo === ".") {
    throw new Error(`Invalid GitHub owner or repo name in "${input}".`);
  }

  return {
    owner,
    repo,
    fullName: `${owner}/${repo}`
  };
}

export function trimText(text: string | null | undefined, maxChars: number): string {
  if (!text) return "";
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function isExcludedPath(path: string): boolean {
  const lower = path.toLowerCase();
  const segments = lower.split("/");
  const fileName = segments[segments.length - 1] ?? "";

  for (let i = 0; i < segments.length - 1; i++) {
    if (EXCLUDED_DIR_SEGMENTS.has(segments[i])) {
      return true;
    }
  }
  if (EXCLUDED_DIR_SEGMENTS.has(fileName) || EXCLUDED_FILENAMES.has(fileName)) {
    return true;
  }
  if (lower.endsWith(".min.js") || lower.endsWith(".min.css")) {
    return true;
  }

  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx !== -1) {
    const ext = fileName.slice(dotIdx);
    if (EXCLUDED_EXTENSIONS.has(ext)) {
      return true;
    }
  }

  return false;
}

function isPrioritySourcePath(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.startsWith("src/") ||
    lower.startsWith("packages/") ||
    lower.startsWith("lib/") ||
    lower.startsWith("app/") ||
    lower.startsWith("server/") ||
    lower.startsWith("worker/") ||
    lower.startsWith("core/") ||
    !lower.includes("/")
  );
}

/**
 * Filters a recursive GitHub git tree down to relevant code/config paths,
 * keeping synchronous processing strictly linear and capped at MAX_TREE_PATHS.
 */
export function filterCodeTreePaths(
  items: GitHubTreeItem[],
  maxPaths = MAX_TREE_PATHS
): GitHubCodeTreeResult {
  const priorityPaths: string[] = [];
  const secondaryPaths: string[] = [];
  let totalKept = 0;

  for (const item of items) {
    if (item.type !== "blob" || !item.path || isExcludedPath(item.path)) {
      continue;
    }
    totalKept++;
    if (priorityPaths.length < maxPaths && isPrioritySourcePath(item.path)) {
      priorityPaths.push(item.path);
    } else if (priorityPaths.length + secondaryPaths.length < maxPaths) {
      secondaryPaths.push(item.path);
    }
  }

  const combined =
    priorityPaths.length >= maxPaths
      ? priorityPaths.slice(0, maxPaths)
      : priorityPaths.concat(secondaryPaths).slice(0, maxPaths);

  return {
    paths: combined,
    truncated: totalKept > maxPaths
  };
}

function buildGitHubHeaders(token?: string): HeadersInit {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "IssueAtlas-Cloudflare-Agent/1.0"
  };
  if (token && token.trim().length > 0) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

async function githubFetchJson<T>(
  pathWithQuery: string,
  token?: string
): Promise<T> {
  const url = `${GITHUB_API_BASE}${pathWithQuery}`;
  const response = await fetch(url, {
    method: "GET",
    headers: buildGitHubHeaders(token)
  });

  if (!response.ok) {
    const remainingHeader = response.headers.get("X-RateLimit-Remaining");
    const resetHeader = response.headers.get("X-RateLimit-Reset") ?? undefined;
    const rateLimitRemaining =
      remainingHeader !== null ? Number.parseInt(remainingHeader, 10) : undefined;

    let apiMessage = response.statusText || `HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as { message?: string };
      if (errBody?.message) {
        apiMessage = errBody.message;
      }
    } catch {
      // Ignore JSON parse errors on non-JSON error responses.
    }

    if (
      response.status === 403 &&
      (rateLimitRemaining === 0 || /rate limit/i.test(apiMessage))
    ) {
      const resetNote = resetHeader
        ? ` Rate limit resets at epoch ${resetHeader}.`
        : "";
      throw new GitHubApiError(
        `GitHub API rate limit exceeded (${apiMessage}).${resetNote} Configure GITHUB_TOKEN for higher limits.`,
        response.status,
        rateLimitRemaining,
        resetHeader
      );
    }

    if (response.status === 404) {
      throw new GitHubApiError(
        `GitHub resource not found (${apiMessage}). Verify the repository is public and exists.`,
        404,
        rateLimitRemaining,
        resetHeader
      );
    }

    throw new GitHubApiError(
      `GitHub API error (${response.status}): ${apiMessage}`,
      response.status,
      rateLimitRemaining,
      resetHeader
    );
  }

  return (await response.json()) as T;
}

export async function fetchRepoMeta(
  owner: string,
  repo: string,
  token?: string
): Promise<GitHubRepoMeta> {
  const data = await githubFetchJson<{
    name: string;
    full_name: string;
    default_branch: string;
    description: string | null;
    stargazers_count: number;
    html_url: string;
    owner: { login: string };
  }>(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, token);

  return {
    owner: data.owner.login,
    repo: data.name,
    fullName: data.full_name,
    defaultBranch: data.default_branch,
    description: data.description,
    stars: data.stargazers_count ?? 0,
    url: data.html_url
  };
}

export async function fetchCodeTree(
  owner: string,
  repo: string,
  branch: string,
  token?: string
): Promise<GitHubCodeTreeResult> {
  const params = new URLSearchParams({ recursive: "1" });
  const data = await githubFetchJson<{
    tree: GitHubTreeItem[];
    truncated?: boolean;
  }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?${params.toString()}`,
    token
  );

  const filtered = filterCodeTreePaths(data.tree ?? [], MAX_TREE_PATHS);
  return {
    paths: filtered.paths,
    truncated: filtered.truncated || Boolean(data.truncated)
  };
}

interface RawGitHubIssue {
  number: number;
  title: string;
  state: "open" | "closed";
  html_url: string;
  body?: string | null;
  labels?: Array<{ name?: string } | string>;
  comments?: number;
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
}

function normalizeIssue(raw: RawGitHubIssue): GitHubIssueItem {
  const labels = (raw.labels ?? [])
    .map((l) => (typeof l === "string" ? l : l.name ?? ""))
    .filter(Boolean);

  return {
    number: raw.number,
    title: raw.title,
    state: raw.state === "closed" ? "closed" : "open",
    url: raw.html_url,
    body: trimText(raw.body, MAX_ISSUE_BODY_CHARS),
    labels,
    comments_count: raw.comments ?? 0,
    created_at: raw.created_at,
    updated_at: raw.updated_at
  };
}

export async function fetchOpenIssues(
  owner: string,
  repo: string,
  token?: string
): Promise<GitHubIssueItem[]> {
  const params = new URLSearchParams({
    state: "open",
    sort: "updated",
    direction: "desc",
    per_page: "50"
  });

  const rawItems = await githubFetchJson<RawGitHubIssue[]>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?${params.toString()}`,
    token
  );

  const issues: GitHubIssueItem[] = [];
  for (const item of rawItems) {
    if (item.pull_request) {
      continue;
    }
    issues.push(normalizeIssue(item));
    if (issues.length >= MAX_OPEN_ISSUES) {
      break;
    }
  }
  return issues;
}

export async function fetchSingleIssue(
  owner: string,
  repo: string,
  issueNumber: number,
  token?: string
): Promise<GitHubIssueItem> {
  const item = await githubFetchJson<RawGitHubIssue>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`,
    token
  );
  if (item.pull_request) {
    throw new GitHubApiError(
      `#${issueNumber} is a pull request, not a GitHub issue.`,
      400
    );
  }
  return normalizeIssue(item);
}

/**
 * Extracts 4–5 sanitized search keywords from free-form text/titles,
 * removing GitHub search syntax characters and noisy stopwords.
 */
export function cleanSearchKeywords(
  keywords: string[],
  maxKeywords = MAX_SEARCH_KEYWORDS
): string[] {
  const cleaned: string[] = [];
  const seen = new Set<string>();

  for (const entry of keywords) {
    const tokens = entry
      .toLowerCase()
      .replace(/\b(?:repo|is|in|label|author|assignee|sort|type):\S+/g, " ")
      .replace(/[^a-z0-9._-]+/g, " ")
      .trim()
      .split(/\s+/);

    for (const rawToken of tokens) {
      const token = rawToken.replace(/^[._-]+|[._-]+$/g, "");
      if (token.length < 3 || token.length > 32) {
        continue;
      }
      if (/^\d+$/.test(token) || STOPWORDS.has(token) || seen.has(token)) {
        continue;
      }
      seen.add(token);
      cleaned.push(token);
      if (cleaned.length >= maxKeywords) {
        return cleaned;
      }
    }
  }

  return cleaned;
}

/**
 * Builds a GitHub issue search query string capped strictly under 200 chars
 * (well below GitHub's 256-char query validation limit).
 */
export function buildSimilarIssuesQuery(
  owner: string,
  repo: string,
  keywords: string[],
  labels: string[] = []
): string {
  const base = `repo:${owner}/${repo} is:issue`;
  let q = base;

  const cleanedKeywords = cleanSearchKeywords(keywords, MAX_SEARCH_KEYWORDS);
  for (const kw of cleanedKeywords) {
    const next = `${q} ${kw}`;
    if (next.length > MAX_SEARCH_QUERY_CHARS) {
      break;
    }
    q = next;
  }

  const safeLabel = labels
    .map((l) => l.replace(/["\\]/g, "").trim())
    .find((l) => l.length >= 2 && l.length <= 28);
  if (safeLabel && cleanedKeywords.length < 2) {
    const labelFilter = `label:"${safeLabel}"`;
    if (q.length + 1 + labelFilter.length <= MAX_SEARCH_QUERY_CHARS) {
      q = `${q} ${labelFilter}`;
    }
  }

  if (q.length > MAX_SEARCH_QUERY_CHARS) {
    return q.slice(0, MAX_SEARCH_QUERY_CHARS).trimEnd();
  }
  return q;
}

export async function searchSimilarIssues(
  owner: string,
  repo: string,
  keywords: string[],
  labels: string[],
  excludeNumber: number,
  token?: string
): Promise<GitHubIssueItem[]> {
  const q = buildSimilarIssuesQuery(owner, repo, keywords, labels);
  const params = new URLSearchParams({
    q,
    sort: "updated",
    order: "desc",
    per_page: String(MAX_SEARCH_ISSUES)
  });

  const data = await githubFetchJson<{
    items: RawGitHubIssue[];
  }>(`/search/issues?${params.toString()}`, token);

  const results: GitHubIssueItem[] = [];
  for (const item of data.items ?? []) {
    if (item.pull_request || item.number === excludeNumber) {
      continue;
    }
    results.push(normalizeIssue(item));
    if (results.length >= MAX_SEARCH_ISSUES) {
      break;
    }
  }
  return results;
}

export async function fetchIssueComments(
  owner: string,
  repo: string,
  issueNumber: number,
  token?: string
): Promise<GitHubIssueComment[]> {
  const params = new URLSearchParams({
    per_page: "10"
  });

  const rawComments = await githubFetchJson<
    Array<{
      user?: { login?: string } | null;
      body?: string | null;
      created_at: string;
      html_url: string;
    }>
  >(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/comments?${params.toString()}`,
    token
  );

  return rawComments
    .filter((c) => Boolean(c.body && c.body.trim().length > 0))
    .slice(0, 8)
    .map((c) => ({
      author: c.user?.login ?? "unknown",
      body: trimText(c.body, 600),
      created_at: c.created_at,
      url: c.html_url
    }));
}

function decodeBase64ToBytes(base64Content: string): Uint8Array {
  const cleaned = base64Content.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function truncateUtf8Bytes(
  bytes: Uint8Array,
  maxBytes = MAX_FILE_BYTES
): { text: string; truncated: boolean; byteLength: number } {
  if (bytes.byteLength <= maxBytes) {
    return {
      text: new TextDecoder("utf-8", { fatal: false }).decode(bytes),
      truncated: false,
      byteLength: bytes.byteLength
    };
  }

  const sliced = bytes.subarray(0, maxBytes);
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(sliced);
  return {
    text: `${decoded}\n... [truncated at ${maxBytes} bytes]`,
    truncated: true,
    byteLength: bytes.byteLength
  };
}

export async function fetchFileContent(
  owner: string,
  repo: string,
  path: string,
  branch: string,
  token?: string
): Promise<GitHubFileContent> {
  const encodedPath = path
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  const params = new URLSearchParams({ ref: branch });
  const data = await githubFetchJson<{
    type: string;
    path: string;
    encoding?: string;
    content?: string;
    html_url?: string;
    size?: number;
  }>(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?${params.toString()}`,
    token
  );

  if (data.type !== "file" || !data.content) {
    throw new GitHubApiError(
      `Path "${path}" is not a readable text file.`,
      400
    );
  }

  const rawBytes =
    data.encoding === "base64"
      ? decodeBase64ToBytes(data.content)
      : new TextEncoder().encode(data.content);

  const { text, truncated, byteLength } = truncateUtf8Bytes(
    rawBytes,
    MAX_FILE_BYTES
  );

  return {
    path: data.path ?? path,
    github_url:
      data.html_url ??
      `https://github.com/${owner}/${repo}/blob/${encodeURIComponent(branch)}/${encodedPath}`,
    content: text,
    truncated,
    byteLength
  };
}
