import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig } from "../../src/types.js";
import { createTestMcp } from "../helpers/test-mcp.js";

function config(directory: string, memoryEnabled = false): DeepThinkConfig {
  const value = structuredClone(DEFAULT_CONFIG);
  value.memory.enabled = memoryEnabled;
  value.memory.directory = join(directory, "memory");
  value.persistence.directory = join(directory, "sessions");
  value.persistence.autoSave = false;
  return value;
}

describe("MCP tool operations", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-operations-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("lists, sets, and gets strategies", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const listed = await mcp.call("strategize", { operation: "list" });
      expect((listed.data as { strategies: unknown[] }).strategies).toHaveLength(6);

      const set = await mcp.call("strategize", { operation: "set", strategy: "red-team" });
      expect(set.data).toMatchObject({ activated: "red-team" });

      const get = await mcp.call("strategize", { operation: "get" });
      expect(get.data).toMatchObject({ activeStrategy: { name: "red-team" } });

      const bad = await mcp.call("strategize", { operation: "set", strategy: "missing" });
      expect(bad.isError).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it("stores, queries, connects, lists, and switches memory libraries", async () => {
    const mcp = await createTestMcp(config(directory, true));
    try {
      const first = await mcp.call("memory", {
        operation: "store",
        content: "Redis cache improves latency",
        type: "conclusion",
        tags: ["cache"],
      });
      const second = await mcp.call("memory", {
        operation: "store",
        content: "Production measurements support the cache",
        type: "evidence",
        tags: ["cache"],
      });
      const firstId = (first.data as { stored: { id: string } }).stored.id;
      const secondId = (second.data as { stored: { id: string } }).stored.id;

      const queried = await mcp.call("memory", { operation: "query", query: "Redis latency", limit: 5 });
      expect((queried.data as { results: unknown[] }).results.length).toBeGreaterThan(0);

      const connected = await mcp.call("memory", {
        operation: "connect",
        sourceId: secondId,
        targetId: firstId,
        relation: "supports",
      });
      expect(connected.data).toMatchObject({ connected: true });

      const libraries = await mcp.call("memory", { operation: "list-libraries" });
      expect((libraries.data as { libraries: string[] }).libraries).toContain("default");

      const switched = await mcp.call("memory", { operation: "switch-library", library: "alternate" });
      expect(switched.data).toMatchObject({ current: "alternate", nodeCount: 0 });

      const missing = await mcp.call("memory", { operation: "query" });
      expect(missing.isError).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it("round-trips manual checkpoints through the MCP tool", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      await mcp.call("think", {
        thought: "first state",
        thoughtNumber: 1,
        totalThoughts: 2,
        nextThoughtNeeded: true,
      });
      const saved = await mcp.call("checkpoint", { operation: "save", name: "manual-one" });
      expect(saved.data).toMatchObject({ saved: "manual-one", thoughtCount: 1 });

      await mcp.call("think", {
        thought: "second state",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
      });
      const listed = await mcp.call("checkpoint", { operation: "list" });
      expect((listed.data as { checkpoints: unknown[] }).checkpoints).toHaveLength(1);

      const loaded = await mcp.call("checkpoint", { operation: "load", name: "manual-one" });
      expect(loaded.data).toMatchObject({ loaded: "manual-one", thoughtCount: 1 });
      expect(mcp.store.getHistory()).toHaveLength(1);

      const deleted = await mcp.call("checkpoint", { operation: "delete", name: "manual-one" });
      expect(deleted.data).toMatchObject({ deleted: "manual-one", success: true });
      expect((await mcp.call("checkpoint", { operation: "load", name: "manual-one" })).isError).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  it("returns JSON, Markdown, and Mermaid reflections", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const empty = await mcp.call("reflect", { focus: "all", format: "json" });
      expect(empty.data).toMatchObject({ summary: "No thoughts to reflect on yet." });

      await mcp.call("think", {
        thought: "Analyze the cache design",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
        reasoningQuality: "high",
      });
      const json = await mcp.call("reflect", { focus: "all", format: "json" });
      expect(json.data).toMatchObject({ progress: { totalThoughts: 1 } });

      const markdown = await mcp.call("reflect", { focus: "all", format: "markdown" });
      expect(markdown.text).toContain("# Deep Think Report");

      const mermaid = await mcp.call("reflect", { focus: "all", format: "mermaid" });
      expect(mermaid.text).toContain("flowchart TD");
    } finally {
      await mcp.close();
    }
  });
});
