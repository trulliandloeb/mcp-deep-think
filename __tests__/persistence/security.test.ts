import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { FileStore } from "../../src/persistence/file-store.js";
import type { CheckpointData } from "../../src/types.js";

function checkpoint(name: string): CheckpointData {
  return {
    name,
    timestamp: new Date().toISOString(),
    sessionId: "security-test",
    thoughtHistory: [],
    branches: {},
    activeStrategy: null,
    stageState: { currentStage: null, stageHistory: [] },
    metadata: {},
  };
}

describe("FileStore security boundaries", () => {
  let dir: string;

  beforeEach(() => {
    dir = join(tmpdir(), `mcp-dt-security-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("never rotates unrelated JSON files", async () => {
    const unrelated = join(dir, "unrelated.json");
    writeFileSync(unrelated, JSON.stringify({ keep: true }));
    const store = new FileStore(dir, 1);

    await store.save("first", checkpoint("first"));
    await new Promise(resolve => setTimeout(resolve, 10));
    await store.save("second", checkpoint("second"));

    expect(existsSync(unrelated)).toBe(true);
    expect(JSON.parse(readFileSync(unrelated, "utf-8"))).toEqual({ keep: true });
  });

  it("rejects names that would collide after sanitization", async () => {
    const store = new FileStore(dir, 10);

    await expect(store.save("a/b", checkpoint("a/b"))).rejects.toThrow(/invalid checkpoint name/i);
    await expect(store.save("a?b", checkpoint("a?b"))).rejects.toThrow(/invalid checkpoint name/i);
    expect(await store.list()).toEqual([]);
  });

  it.runIf(process.platform !== "win32")("refuses to overwrite a symlink target", async () => {
    const victim = join(dir, "victim.json");
    const target = join(dir, "checkpoint-cp.json");
    writeFileSync(victim, JSON.stringify({ protected: true }));
    symlinkSync(victim, target);
    const store = new FileStore(dir, 10);

    await expect(store.save("cp", checkpoint("cp"))).rejects.toThrow(/symbolic link/i);
    expect(JSON.parse(readFileSync(victim, "utf-8"))).toEqual({ protected: true });
  });

  it.runIf(process.platform !== "win32")("refuses a symlinked storage directory", async () => {
    const realDir = join(dir, "real-sessions");
    const linkedDir = join(dir, "linked-sessions");
    mkdirSync(realDir);
    symlinkSync(realDir, linkedDir);
    const store = new FileStore(linkedDir, 10);

    await expect(store.save("cp", checkpoint("cp"))).rejects.toThrow(/symbolic link/i);
    expect(existsSync(join(realDir, "checkpoint-cp.json"))).toBe(false);
  });

  it("ignores structurally invalid checkpoint JSON", async () => {
    writeFileSync(join(dir, "bad.json"), "{}", "utf-8");
    const store = new FileStore(dir, 10);

    expect(await store.list()).toEqual([]);
  });
});
