import { describe, expect, it } from "vitest";
import {
  InvestigationReportSchema,
  Phase1IssueSummarySchema,
  extractJsonPayload
} from "../src/schemas";

describe("Phase1IssueSummarySchema", () => {
  it("accepts a valid issue summary card payload", () => {
    const parsed = Phase1IssueSummarySchema.safeParse({
      number: 412,
      title: "WebSocket stream drops on hibernate wake",
      url: "https://github.com/cloudflare/agents/issues/412",
      plain_english_summary:
        "Active chat streams occasionally stall when the Durable Object wakes from hibernation.",
      difficulty: "medium",
      why_it_matters: "Prevents partial responses on long-running chat turns.",
      labels: ["bug", "streaming"],
      comments_count: 4
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects malformed issue summary payloads", () => {
    const badDifficulty = Phase1IssueSummarySchema.safeParse({
      number: 10,
      title: "Broken",
      url: "https://github.com/cloudflare/agents/issues/10",
      plain_english_summary: "Summary",
      difficulty: "extreme",
      why_it_matters: "Matters"
    });
    expect(badDifficulty.success).toBe(false);

    const badUrl = Phase1IssueSummarySchema.safeParse({
      number: -5,
      title: "",
      url: "not-a-url",
      plain_english_summary: "Summary",
      difficulty: "easy",
      why_it_matters: "Matters"
    });
    expect(badUrl.success).toBe(false);
  });
});

describe("InvestigationReportSchema", () => {
  it("validates a complete investigation report citing origin and solution past issues", () => {
    const report = {
      repo: "cloudflare/agents",
      issue_number: 412,
      issue_title: "WebSocket stream drops on hibernate wake",
      issue_url: "https://github.com/cloudflare/agents/issues/412",
      root_cause_summary:
        "Pending resume listeners are cleared before the DO finishes restoring stream state.",
      origin_files: [
        {
          path: "packages/ai-chat/src/index.ts",
          github_url:
            "https://github.com/cloudflare/agents/blob/main/packages/ai-chat/src/index.ts",
          reason: "Handles WebSocket stream resumption during hibernation wake.",
          cited_issue_numbers: [305]
        }
      ],
      fix_plan: [
        {
          step: 1,
          details: "Preserve pending resume socket IDs until CF_AGENT_STREAM_RESUMING ACK arrives.",
          cited_issue_numbers: [288]
        }
      ],
      similar_issues: [
        {
          number: 305,
          title: "Hibernation drops active SSE/WS listeners",
          state: "open",
          url: "https://github.com/cloudflare/agents/issues/305",
          used_for: "origin_clue",
          how_it_was_solved: null
        },
        {
          number: 288,
          title: "Stream resume handshake race on reconnect",
          state: "closed",
          url: "https://github.com/cloudflare/agents/issues/288",
          used_for: "solution_idea",
          how_it_was_solved: "Tracked pending resume connection IDs until client ACK."
        },
        {
          number: 199,
          title: "Timeout settings for long responses",
          state: "closed",
          url: "https://github.com/cloudflare/agents/issues/199",
          used_for: "context_only",
          how_it_was_solved: "Increased stall timeout configuration."
        }
      ],
      used_past_issue_fallback: false
    };

    const parsed = InvestigationReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);
  });

  it("validates a fallback direct-code-analysis report when no similar issues help", () => {
    const parsed = InvestigationReportSchema.safeParse({
      repo: "vitejs/vite",
      issue_number: 9999,
      issue_title: "CSS sourcemap path mismatch on Windows",
      issue_url: "https://github.com/vitejs/vite/issues/9999",
      root_cause_summary: "Backslashes are not normalized before computing relative sourceRoot.",
      origin_files: [
        {
          path: "packages/vite/src/node/plugins/css.ts",
          github_url:
            "https://github.com/vitejs/vite/blob/main/packages/vite/src/node/plugins/css.ts",
          reason: "Builds final PostCSS sourcemap paths without slash normalization.",
          cited_issue_numbers: []
        }
      ],
      fix_plan: [
        {
          step: 1,
          details: "Normalize Windows separators with normalizePath() before joining source paths.",
          cited_issue_numbers: []
        }
      ],
      similar_issues: [],
      used_past_issue_fallback: true
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects malformed InvestigationReport payloads", () => {
    const invalidEnum = InvestigationReportSchema.safeParse({
      repo: "invalid-repo-format",
      issue_number: 1,
      issue_title: "Bad",
      issue_url: "https://github.com/a/b/issues/1",
      root_cause_summary: "Summary",
      origin_files: [],
      fix_plan: [{ step: 1, details: "Fix it", cited_issue_numbers: [] }],
      similar_issues: [
        {
          number: 2,
          title: "Old",
          state: "closed",
          url: "https://github.com/a/b/issues/2",
          used_for: "invalid_usage",
          how_it_was_solved: "Done"
        }
      ],
      used_past_issue_fallback: "false"
    });

    expect(invalidEnum.success).toBe(false);
  });
});

describe("extractJsonPayload", () => {
  it("parses raw JSON, fenced code blocks, and prose-wrapped JSON", () => {
    expect(extractJsonPayload('{"ok":true}')).toEqual({ ok: true });
    expect(
      extractJsonPayload('Here is the JSON:\n```json\n{"items":[1,2]}\n```\nDone.')
    ).toEqual({ items: [1, 2] });
    expect(
      extractJsonPayload('Sure! {"msg":"hello {world}"} trailing note')
    ).toEqual({ msg: "hello {world}" });
  });

  it("throws on empty or invalid text", () => {
    expect(() => extractJsonPayload("")).toThrow();
    expect(() => extractJsonPayload("No JSON here at all")).toThrow();
  });
});
