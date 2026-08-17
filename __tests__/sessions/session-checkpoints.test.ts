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
  value.persistence.stateDirectory = join(directory, "state");
  value.persistence.autoSave = false;
  return value;
}

describe("session-scoped checkpoints", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-session-checkpoints-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("keeps identical checkpoint names isolated by session", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const a = (await mcp.call("session", { operation: "create", name: "a" })).data as { sessionId: string };
      const b = (await mcp.call("session", { operation: "create", name: "b" })).data as { sessionId: string };
      await mcp.call("think", {
        sessionId: a.sessionId,
        expectedRevision: 0,
        thought: "A state",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
      });
      await mcp.call("think", {
        sessionId: b.sessionId,
        expectedRevision: 0,
        thought: "B state one",
        thoughtNumber: 1,
        totalThoughts: 2,
        nextThoughtNeeded: true,
      });
      await mcp.call("think", {
        sessionId: b.sessionId,
        expectedRevision: 1,
        thought: "B state two",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
      });
      for (const sessionId of [a.sessionId, b.sessionId]) {
        const saved = await mcp.call("checkpoint", {
          operation: "save",
          sessionId,
          name: "same-name",
        });
        expect(saved.isError).not.toBe(true);
      }

      const listA = await mcp.call("checkpoint", { operation: "list", sessionId: a.sessionId });
      const listB = await mcp.call("checkpoint", { operation: "list", sessionId: b.sessionId });
      expect((listA.data as { checkpoints: Array<{ thoughtCount: number }> }).checkpoints).toEqual([
        expect.objectContaining({ thoughtCount: 1 }),
      ]);
      expect((listB.data as { checkpoints: Array<{ thoughtCount: number }> }).checkpoints).toEqual([
        expect.objectContaining({ thoughtCount: 2 }),
      ]);
    } finally {
      await mcp.close();
    }
  });

  it("restores in place and forks a new session from a checkpoint", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      const created = (await mcp.call("session", { operation: "create", name: "source" })).data as { sessionId: string };
      await mcp.call("think", {
        sessionId: created.sessionId,
        expectedRevision: 0,
        thought: "checkpoint state",
        thoughtNumber: 1,
        totalThoughts: 2,
        nextThoughtNeeded: true,
      });
      await mcp.call("checkpoint", {
        operation: "save",
        sessionId: created.sessionId,
        expectedRevision: 1,
        name: "before-change",
      });
      await mcp.call("think", {
        sessionId: created.sessionId,
        expectedRevision: 1,
        thought: "later state",
        thoughtNumber: 2,
        totalThoughts: 2,
        nextThoughtNeeded: false,
      });

      const restored = await mcp.call("checkpoint", {
        operation: "load",
        sessionId: created.sessionId,
        expectedRevision: 2,
        name: "before-change",
      });
      expect(restored.data).toMatchObject({
        sessionId: created.sessionId,
        revision: 3,
        thoughtCount: 1,
      });

      const forked = await mcp.call("checkpoint", {
        operation: "fork",
        sessionId: created.sessionId,
        name: "before-change",
        newSessionName: "checkpoint-fork",
      });
      expect(forked.data).toMatchObject({ revision: 0, thoughtCount: 1, name: "checkpoint-fork" });
      expect((forked.data as { sessionId: string }).sessionId).not.toBe(created.sessionId);
    } finally {
      await mcp.close();
    }
  });

  it("creates session-scoped automatic checkpoints after a committed thought", async () => {
    const value = config(directory);
    value.persistence.autoSave = true;
    value.thinking.autoCheckpointEvery = 1;
    const mcp = await createTestMcp(value);
    try {
      const created = (await mcp.call("session", { operation: "create" })).data as { sessionId: string };
      const result = await mcp.call("think", {
        sessionId: created.sessionId,
        expectedRevision: 0,
        thought: "auto state",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
      });
      expect(result.data).toMatchObject({
        sessionId: created.sessionId,
        revision: 1,
        autoCheckpoint: { saved: true },
      });
      const listed = await mcp.call("checkpoint", { operation: "list", sessionId: created.sessionId });
      expect((listed.data as { checkpoints: Array<{ thoughtCount: number }> }).checkpoints).toEqual([
        expect.objectContaining({ thoughtCount: 1 }),
      ]);
    } finally {
      await mcp.close();
    }
  });

  it("explicitly imports a legacy global checkpoint into a target session", async () => {
    const mcp = await createTestMcp(config(directory));
    try {
      await mcp.call("think", {
        thought: "legacy state",
        thoughtNumber: 1,
        totalThoughts: 1,
        nextThoughtNeeded: false,
      });
      await mcp.call("checkpoint", { operation: "save", name: "legacy-one" });
      const target = (await mcp.call("session", { operation: "create", name: "target" })).data as { sessionId: string };

      const imported = await mcp.call("checkpoint", {
        operation: "import-legacy",
        sessionId: target.sessionId,
        expectedRevision: 0,
        name: "legacy-one",
      });
      expect(imported.data).toMatchObject({
        imported: "legacy-one",
        sessionId: target.sessionId,
        revision: 1,
        thoughtCount: 1,
      });
    } finally {
      await mcp.close();
    }
  });
});
