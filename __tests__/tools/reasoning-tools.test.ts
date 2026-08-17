import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig } from "../../src/types.js";
import { createTestMcp } from "../helpers/test-mcp.js";

function makeConfig(directory: string): DeepThinkConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.memory.enabled = false;
  config.memory.directory = join(directory, "memory");
  config.persistence.directory = join(directory, "sessions");
  config.persistence.autoSave = false;
  return config;
}

describe("reasoning tool invariants", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-tools-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("returns a real MCP error when memory is disabled", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      const result = await mcp.call("memory", {
        operation: "store",
        content: "must not persist",
      });

      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/memory is disabled/i);
    } finally {
      await mcp.close();
    }
  });

  it("surfaces confidence below the configured threshold", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      const result = await mcp.call("think", {
        thought: "low confidence",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
        confidence: 0.2,
      });

      expect((result.data as { feedback: string[] }).feedback.some(item => item.includes("below the configured threshold"))).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it("emits chain, confidence, tagging, and quality feedback", async () => {
    const config = makeConfig(directory);
    config.thinking.maxThoughts = 3;
    const mcp = await createTestMcp(config);
    try {
      const feedback: string[] = [];
      const confidences = [0.9, 0.8, 0.2, 0.2, 0.2];
      const qualities = ["high", "medium", "low", "low", "low"] as const;
      for (let index = 0; index < 5; index++) {
        const result = await mcp.call("think", {
          thought: `step ${index + 1}`,
          thoughtNumber: index + 1,
          totalThoughts: 5,
          nextThoughtNeeded: index < 4,
          confidence: confidences[index],
          reasoningQuality: qualities[index],
        });
        feedback.push(...(result.data as { feedback: string[] }).feedback);
      }

      expect(feedback.some(item => item.includes("Approaching thought limit"))).toBe(true);
      expect(feedback.some(item => item.includes("Confidence has dropped"))).toBe(true);
      expect(feedback.some(item => item.includes("Adding tags"))).toBe(true);
      expect(feedback.some(item => item.includes("low-quality"))).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it("auto-recalls and auto-stores memory when explicitly enabled", async () => {
    const config = makeConfig(directory);
    config.memory.enabled = true;
    config.memory.autoRecall = true;
    config.memory.autoStore = true;
    const mcp = await createTestMcp(config);
    try {
      await mcp.call("memory", {
        operation: "store",
        content: "Redis cache reduces request latency",
        type: "evidence",
        tags: ["cache"],
      });
      const result = await mcp.call("think", {
        thought: "Redis cache latency",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
        confidence: 0.9,
      });
      expect((result.data as { feedback: string[] }).feedback.some(item => item.includes("Memory recall"))).toBe(true);

      const libraries = await mcp.call("memory", { operation: "list-libraries" });
      expect(libraries.data).toMatchObject({ defaultStats: { nodeCount: 2 } });
    } finally {
      await mcp.close();
    }
  });

  it("does not reset stage flow when the same strategy is repeated", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      const first = await mcp.call("think", {
        thought: "define the problem",
        thoughtNumber: 1,
        totalThoughts: 2,
        nextThoughtNeeded: true,
        strategy: "first-principles",
        stage: "identify_problem",
      });
      const second = await mcp.call("think", {
        thought: "list assumptions",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
        strategy: "first-principles",
        stage: "list_assumptions",
      });

      expect(first.isError).not.toBe(true);
      expect(second.isError).not.toBe(true);
      expect(second.data).toMatchObject({
        thoughtHistoryLength: 2,
        currentStage: "list_assumptions",
        stageProgress: "2/7 (list_assumptions)",
      });
    } finally {
      await mcp.close();
    }
  });

  it("rejects an unknown strategy without storing the thought", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      const result = await mcp.call("think", {
        thought: "bad strategy",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
        strategy: "typo-strategy",
      });

      expect(result.isError).toBe(true);
      expect(mcp.store.getHistory()).toEqual([]);
    } finally {
      await mcp.close();
    }
  });

  it("rejects an invalid stage transition without storing or checkpointing the thought", async () => {
    const config = makeConfig(directory);
    config.persistence.autoSave = true;
    config.thinking.autoCheckpointEvery = 1;
    const mcp = await createTestMcp(config);
    try {
      await mcp.call("strategize", { operation: "set", strategy: "first-principles" });
      const result = await mcp.call("think", {
        thought: "skip directly to rebuild",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
        stage: "rebuild",
      });

      expect(result.isError).toBe(true);
      expect(mcp.store.getHistory()).toEqual([]);
      expect(mcp.store.getStageState().currentStage).toBeNull();
      expect(existsSync(config.persistence.directory)).toBe(false);
    } finally {
      await mcp.close();
    }
  });

  it("rejects a branch whose source thought does not exist", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      const result = await mcp.call("think", {
        thought: "orphan branch",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
        branchFromThought: 99,
        branchId: "orphan",
      });

      expect(result.isError).toBe(true);
      expect(mcp.store.getHistory()).toEqual([]);
    } finally {
      await mcp.close();
    }
  });

  it("rejects merging unknown branches", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      const result = await mcp.call("branch", {
        operation: "merge",
        branchA: "missing-a",
        branchB: "missing-b",
        mergeConclusion: "not valid",
        winningBranch: "missing-a",
        rationale: "none",
      });

      expect(result.isError).toBe(true);
      expect(mcp.store.getHistory()).toEqual([]);
    } finally {
      await mcp.close();
    }
  });

  it("classifies topically similar opposite branches as disagreements", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      await mcp.call("think", {
        thought: "cache decision",
        thoughtNumber: 1,
        totalThoughts: 3,
        nextThoughtNeeded: true,
      });
      await mcp.call("think", {
        thought: "We should use Redis cache in production",
        thoughtNumber: 2,
        totalThoughts: 3,
        nextThoughtNeeded: true,
        branchFromThought: 1,
        branchId: "use-cache",
      });
      await mcp.call("think", {
        thought: "We should not use Redis cache in production",
        thoughtNumber: 3,
        totalThoughts: 3,
        nextThoughtNeeded: false,
        branchFromThought: 1,
        branchId: "avoid-cache",
      });
      const result = await mcp.call("branch", {
        operation: "compare",
        branchA: "use-cache",
        branchB: "avoid-cache",
      });

      expect(result.data).toMatchObject({ agreements: [] });
      expect((result.data as { disagreements: string[] }).disagreements).toHaveLength(1);
    } finally {
      await mcp.close();
    }
  });

  it("uses the maximum thought number when merging valid branches", async () => {
    const mcp = await createTestMcp(makeConfig(directory));
    try {
      await mcp.call("think", {
        thought: "root",
        thoughtNumber: 10,
        totalThoughts: 12,
        nextThoughtNeeded: true,
      });
      await mcp.call("think", {
        thought: "option a",
        thoughtNumber: 11,
        totalThoughts: 12,
        nextThoughtNeeded: true,
        branchFromThought: 10,
        branchId: "a",
      });
      await mcp.call("think", {
        thought: "option b",
        thoughtNumber: 12,
        totalThoughts: 12,
        nextThoughtNeeded: true,
        branchFromThought: 10,
        branchId: "b",
      });
      const result = await mcp.call("branch", {
        operation: "merge",
        branchA: "a",
        branchB: "b",
        mergeConclusion: "choose a",
        winningBranch: "a",
        rationale: "better evidence",
      });

      expect(result.isError).not.toBe(true);
      expect(result.data).toMatchObject({ mergedThoughtNumber: 13, winningBranch: "a" });
    } finally {
      await mcp.close();
    }
  });
});
