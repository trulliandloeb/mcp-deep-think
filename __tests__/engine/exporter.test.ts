import { describe, expect, it } from "vitest";
import { ExportEngine } from "../../src/engine/exporter.js";
import type { ReflectionResult, StoredThought } from "../../src/types.js";

function thought(number: number, text: string, extra: Partial<StoredThought> = {}): StoredThought {
  return {
    thought: text,
    thoughtNumber: number,
    totalThoughts: 3,
    nextThoughtNeeded: true,
    timestamp: new Date().toISOString(),
    sessionId: "export-test",
    ...extra,
  };
}

function reflection(completion: number): ReflectionResult {
  return {
    summary: "summary",
    patterns: [],
    suggestions: [],
    practiceViolations: [],
    progress: {
      totalThoughts: 2,
      uniqueTopics: 0,
      branchesExplored: 0,
      averageConfidence: null,
      confidenceTrend: "unknown",
      estimatedCompletion: completion,
    },
  };
}

describe("ExportEngine", () => {
  it("renders completion percentages without multiplying twice", () => {
    const markdown = new ExportEngine().toMarkdown(
      [thought(1, "first"), thought(2, "second")],
      {},
      reflection(67),
      null,
    ).content;

    expect(markdown).toContain("| Est. completion | 67% |");
    expect(markdown).not.toContain("6700%");
  });

  it("renders each branch thought once in Mermaid", () => {
    const root = thought(1, "root");
    const branch = thought(2, "alternative", { branchFromThought: 1, branchId: "option-a" });
    const mermaid = new ExportEngine().toMermaid(
      [root, branch],
      { "option-a": [branch] },
    ).content;

    expect(mermaid.match(/#2: alternative/g)).toHaveLength(1);
    expect(mermaid).toContain('T1 -. "option-a" .-> B_option_a_2');
  });

  it("renders rich Markdown metadata, findings, and long thought details", () => {
    const long = thought(1, "x".repeat(320), {
      confidence: 0.4,
      tags: ["risk"],
      reasoningQuality: "low",
      meta_thought: "might be wrong",
    });
    const result = reflection(33);
    result.patterns.push({
      type: "circular",
      description: "loop",
      involvedThoughts: [1, 3],
      severity: "critical",
    });
    result.practiceViolations.push({ rule: "avoid loops", thoughtNumber: 1, explanation: "looped" });
    result.metaCognition = {
      assessed: 1,
      total: 1,
      distribution: { high: 0, medium: 0, low: 1 },
      trend: "declining",
      weakSpots: [1],
    };
    result.suggestions.push("Re-evaluate");

    const markdown = new ExportEngine().toMarkdown([long], {}, result, "red-team").content;
    expect(markdown).toContain("<details><summary>Full text</summary>");
    expect(markdown).toContain("meta\\_thought");
    expect(markdown).toContain("### Meta-Cognition");
    expect(markdown).toContain("### Practice Violations");
    expect(markdown).toContain("## Suggestions");
  });

  it("renders revision edges, branch chains, and quality styles", () => {
    const root = thought(1, "root", { reasoningQuality: "high" });
    const revision = thought(2, "revised", { isRevision: true, revisesThought: 1 });
    const branchA = thought(3, "branch low", {
      branchFromThought: 1,
      branchId: "option/a",
      reasoningQuality: "low",
    });
    const branchB = thought(4, "branch continuation", {
      branchFromThought: 1,
      branchId: "option/a",
    });

    const mermaid = new ExportEngine().toMermaid(
      [root, revision, branchA, branchB],
      { "option/a": [branchA, branchB] },
    ).content;
    expect(mermaid).toContain("T2 -.->|revises| T1");
    expect(mermaid).toContain("B_option_a_3 --> B_option_a_4");
    expect(mermaid).toContain("style T1 fill:#efe");
    expect(mermaid).toContain("style B_option_a_3 fill:#fee");
  });
});
