import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { CognitiveMemory } from "../../src/engine/cognitive-memory.js";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig } from "../../src/types.js";

function config(): DeepThinkConfig {
  return {
    ...structuredClone(DEFAULT_CONFIG),
    memory: {
      ...structuredClone(DEFAULT_CONFIG.memory),
      enabled: true,
      library: "default",
      autoStore: false,
      autoRecall: false,
    },
  };
}

describe("CognitiveMemory persistence security", () => {
  let dir: string;
  let previousCwd: string;

  beforeEach(() => {
    previousCwd = process.cwd();
    dir = join(tmpdir(), `mcp-dt-memory-security-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(previousCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("rejects library names that escape the memory directory", async () => {
    const memory = new CognitiveMemory(config());

    await expect(memory.switchLibrary("../../escaped")).rejects.toThrow(/invalid memory library/i);
    expect(existsSync(join(dir, "escaped.json"))).toBe(false);
  });

  it("does not silently replace a corrupted library", () => {
    const memoryDir = join(dir, ".deep-think", "memory");
    mkdirSync(memoryDir, { recursive: true });
    const library = join(memoryDir, "default.json");
    writeFileSync(library, "{broken", "utf-8");

    expect(() => new CognitiveMemory(config())).toThrow(/corrupt|invalid/i);
    expect(readFileSync(library, "utf-8")).toBe("{broken");
  });

  it("rejects duplicate IDs and dangling graph connections", () => {
    const memoryDir = join(dir, ".deep-think", "memory");
    mkdirSync(memoryDir, { recursive: true });
    const timestamp = new Date().toISOString();
    writeFileSync(join(memoryDir, "default.json"), JSON.stringify({
      nodes: [{
        id: "node-a",
        type: "thought",
        content: "broken graph",
        tags: [],
        connections: [{ targetId: "missing", relation: "supports" }],
        timestamp,
      }],
      meta: { created: timestamp, lastModified: timestamp },
    }));

    expect(() => new CognitiveMemory(config())).toThrow(/dangling connection/i);
  });

  it("honors the configured directory and maxNodes", async () => {
    const configured = config();
    configured.memory.directory = join(dir, "custom-memory");
    configured.memory.maxNodes = 1;
    const memory = new CognitiveMemory(configured);

    await memory.store("first", "thought", []);
    await expect(memory.store("second", "thought", [])).rejects.toThrow(/maxNodes/i);
    expect(existsSync(join(dir, "custom-memory", "default.json"))).toBe(true);
    expect(existsSync(join(dir, ".deep-think", "memory", "default.json"))).toBe(false);
  });

  it("retrieves Chinese memory by related Chinese terms", async () => {
    const memory = new CognitiveMemory(config());
    await memory.store("自动检查点可以修复持久化状态丢失问题", "conclusion", ["持久化"]);

    const results = await memory.query("检查点持久化", 5);
    expect(results).toHaveLength(1);
    expect(results[0]?.node.content).toContain("自动检查点");
  });

  it("serializes stale instances without losing either write", async () => {
    const configured = config();
    configured.memory.directory = join(dir, "shared-memory");
    const first = new CognitiveMemory(configured);
    const second = new CognitiveMemory(configured);

    await Promise.all([
      first.store("from first", "thought", [], undefined, "shared"),
      second.store("from second", "thought", [], undefined, "shared"),
    ]);

    const stats = await new CognitiveMemory(configured).getStats("shared");
    expect(stats).toMatchObject({ nodeCount: 2, revision: 2 });
  });

  it("keeps explicit libraries isolated from compatibility switching", async () => {
    const memory = new CognitiveMemory(config());
    await memory.store("alpha item", "thought", [], undefined, "alpha");
    await memory.store("beta item", "thought", [], undefined, "beta");
    await memory.switchLibrary("beta");

    expect(await memory.query("alpha", 5, "alpha")).toHaveLength(1);
    expect(await memory.query("alpha", 5, "beta")).toHaveLength(0);
  });

  it("times out on a live memory lock and recovers a dead stale lock", async () => {
    const configured = config();
    configured.memory.directory = join(dir, "locked-memory");
    configured.persistence.lockTimeoutMs = 50;
    configured.persistence.staleLockMs = 1000;
    const memory = new CognitiveMemory(configured);
    const lock = join(configured.memory.directory, "default.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid }));
    await expect(memory.store("blocked", "thought", [])).rejects.toThrow(/timed out/i);

    writeFileSync(lock, JSON.stringify({ pid: 99_999_999 }));
    const old = new Date(Date.now() - 5000);
    utimesSync(lock, old, old);
    await expect(memory.store("recovered", "thought", [])).resolves.toMatchObject({ content: "recovered" });
  });

  it.runIf(process.platform !== "win32")("refuses to overwrite a symlinked library", () => {
    const memoryDir = join(dir, ".deep-think", "memory");
    mkdirSync(memoryDir, { recursive: true });
    const victim = join(dir, "victim.json");
    const original = JSON.stringify({
      nodes: [],
      meta: { created: new Date().toISOString(), lastModified: new Date().toISOString() },
    });
    writeFileSync(victim, original, "utf-8");
    symlinkSync(victim, join(memoryDir, "default.json"));

    expect(() => new CognitiveMemory(config())).toThrow(/symbolic link/i);
    expect(readFileSync(victim, "utf-8")).toBe(original);
  });
});
