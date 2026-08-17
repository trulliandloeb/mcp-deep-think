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
});
