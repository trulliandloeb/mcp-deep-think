import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { CheckpointService } from "../../src/persistence/checkpoint-service.js";
import { ThoughtStore } from "../../src/engine/thought-store.js";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig } from "../../src/types.js";

function makeConfig(directory: string, autoSave = true, interval = 2): DeepThinkConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.persistence.directory = directory;
  config.persistence.autoSave = autoSave;
  config.persistence.maxCheckpoints = 10;
  config.thinking.autoCheckpointEvery = interval;
  return config;
}

function addThought(store: ThoughtStore, number: number): void {
  store.addThought({
    thought: `thought ${number}`,
    thoughtNumber: number,
    totalThoughts: 2,
    nextThoughtNeeded: number < 2,
    reasoningQuality: "high",
  });
}

describe("CheckpointService", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-checkpoints-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("creates an automatic checkpoint exactly on the configured interval", async () => {
    const store = new ThoughtStore(makeConfig(directory));
    const service = new CheckpointService(store, makeConfig(directory));

    addThought(store, 1);
    expect(await service.maybeAutoSave()).toEqual({ saved: false });
    expect(await service.list()).toEqual([]);

    addThought(store, 2);
    const result = await service.maybeAutoSave();
    expect(result.saved).toBe(true);
    expect(result.name).toMatch(/^auto-[A-Za-z0-9_-]+-2$/);

    const checkpoints = await service.list();
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({
      name: result.name,
      thoughtCount: 2,
      currentStage: null,
    });
  });

  it("does not auto-save when persistence.autoSave is false", async () => {
    const config = makeConfig(directory, false, 1);
    const store = new ThoughtStore(config);
    const service = new CheckpointService(store, config);
    addThought(store, 1);

    expect(await service.maybeAutoSave()).toEqual({ saved: false });
    expect(await service.list()).toEqual([]);
  });

  it("supports custom strategy checkpoint stages before the interval", async () => {
    const config = makeConfig(directory, true, 10);
    config.strategies.custom = [{
      name: "api-design",
      description: "Design an API",
      steps: ["schema", "review"],
      checkpoints: ["schema-complete"],
    }];
    const store = new ThoughtStore(config);
    const service = new CheckpointService(store, config);
    store.setActiveStrategy("api-design");
    store.addThought({
      thought: "schema is ready",
      thoughtNumber: 1,
      totalThoughts: 2,
      nextThoughtNeeded: true,
      stage: "schema-complete",
    });

    const result = await service.maybeAutoSave();
    expect(result.saved).toBe(true);
    expect((await service.list())[0]?.thoughtCount).toBe(1);
  });

  it("preserves branches, strategy, and stage state", async () => {
    const config = makeConfig(directory, true, 1);
    const store = new ThoughtStore(config);
    const service = new CheckpointService(store, config);
    store.setActiveStrategy("first-principles");
    store.advanceStage("identify_problem");
    store.addThought({
      thought: "branch thought",
      thoughtNumber: 1,
      totalThoughts: 1,
      nextThoughtNeeded: false,
      branchFromThought: 1,
      branchId: "alternative",
    });

    const saved = await service.maybeAutoSave();
    expect(saved.saved).toBe(true);

    store.clear();
    store.setActiveStrategy(null);
    await service.load(saved.name!);
    expect(store.getHistory()).toHaveLength(1);
    expect(store.getBranchIds()).toEqual(["alternative"]);
    expect(store.getActiveStrategy()).toBe("first-principles");
    expect(store.getStageState()).toEqual({
      currentStage: "identify_problem",
      stageHistory: ["identify_problem"],
    });
  });
});
