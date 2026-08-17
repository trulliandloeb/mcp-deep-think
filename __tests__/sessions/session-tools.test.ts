import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig } from "../../src/types.js";
import { createTestMcp } from "../helpers/test-mcp.js";

function config(directory: string): DeepThinkConfig {
  const value = structuredClone(DEFAULT_CONFIG);
  value.memory.enabled = false;
  value.memory.directory = join(directory, "memory");
  value.persistence.directory = join(directory, "checkpoints");
  value.persistence.autoSave = false;
  Object.assign(value.persistence, {
    stateDirectory: join(directory, "state"),
    lockTimeoutMs: 1000,
    staleLockMs: 5000,
  });
  return value;
}

describe("session MCP tool", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-session-tools-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("continues one session with explicit revisions", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const created = await mcp.call("session", { operation: "create", name: "chain" });
      const sessionId = (created.data as { sessionId: string }).sessionId;
      expect(created.data).toMatchObject({ sessionId, revision: 0, thoughtCount: 0 });

      const first = await mcp.call("think", {
        sessionId,
        expectedRevision: 0,
        thought: "first",
        thoughtNumber: 1,
        totalThoughts: 2,
        nextThoughtNeeded: true,
      });
      expect(first.data).toMatchObject({ sessionId, revision: 1, thoughtHistoryLength: 1 });

      const second = await mcp.call("think", {
        sessionId,
        expectedRevision: 1,
        thought: "second",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
      });
      expect(second.data).toMatchObject({ sessionId, revision: 2, thoughtHistoryLength: 2 });

      const reflected = await mcp.call("reflect", { sessionId, focus: "progress", format: "json" });
      expect(reflected.data).toMatchObject({
        sessionId,
        revision: 2,
        progress: { totalThoughts: 2 },
      });
    } finally {
      await mcp.close();
    }
  });

  it("isolates interleaved session histories and rejects stale writes", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const a = (await mcp.call("session", { operation: "create", name: "a" })).data as { sessionId: string };
      const b = (await mcp.call("session", { operation: "create", name: "b" })).data as { sessionId: string };
      await mcp.call("think", {
        sessionId: a.sessionId,
        expectedRevision: 0,
        thought: "A only",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
      });
      await mcp.call("think", {
        sessionId: b.sessionId,
        expectedRevision: 0,
        thought: "B only",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
      });

      const strategyA = await mcp.call("strategize", {
        operation: "set",
        sessionId: a.sessionId,
        expectedRevision: 1,
        strategy: "red-team",
      });
      expect(strategyA.data).toMatchObject({ sessionId: a.sessionId, revision: 2, activated: "red-team" });
      await mcp.call("think", {
        sessionId: a.sessionId,
        expectedRevision: 2,
        thought: "A branch",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
        branchFromThought: 1,
        branchId: "a-only",
      });

      const readA = await mcp.call("session", { operation: "get", sessionId: a.sessionId });
      const readB = await mcp.call("session", { operation: "get", sessionId: b.sessionId });
      expect(readA.data).toMatchObject({ revision: 3, thoughtCount: 2, branchCount: 1, activeStrategy: "red-team" });
      expect(readB.data).toMatchObject({ revision: 1, thoughtCount: 1, branchCount: 0, activeStrategy: null });

      const branchesA = await mcp.call("branch", { operation: "list", sessionId: a.sessionId });
      const branchesB = await mcp.call("branch", { operation: "list", sessionId: b.sessionId });
      expect((branchesA.data as { branches: unknown[] }).branches).toHaveLength(1);
      expect((branchesB.data as { branches: unknown[] }).branches).toHaveLength(0);

      const stale = await mcp.call("think", {
        sessionId: a.sessionId,
        expectedRevision: 0,
        thought: "stale",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
      });
      expect(stale.isError).toBe(true);
      expect(stale.text).toMatch(/revision conflict/i);
    } finally {
      await mcp.close();
    }
  });

  it("lists, forks, resets, and deletes sessions", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const created = (await mcp.call("session", { operation: "create", name: "source" })).data as { sessionId: string };
      const forked = await mcp.call("session", {
        operation: "fork",
        sessionId: created.sessionId,
        name: "forked",
      });
      const forkId = (forked.data as { sessionId: string }).sessionId;
      expect(forkId).not.toBe(created.sessionId);

      const listed = await mcp.call("session", { operation: "list" });
      expect((listed.data as { sessions: unknown[] }).sessions).toHaveLength(2);

      const reset = await mcp.call("session", {
        operation: "reset",
        sessionId: created.sessionId,
        expectedRevision: 0,
      });
      expect(reset.data).toMatchObject({ sessionId: created.sessionId, revision: 1, thoughtCount: 0 });

      const deleted = await mcp.call("session", {
        operation: "delete",
        sessionId: forkId,
        expectedRevision: 0,
      });
      expect(deleted.data).toMatchObject({ deleted: forkId, success: true });
    } finally {
      await mcp.close();
    }
  });
});
