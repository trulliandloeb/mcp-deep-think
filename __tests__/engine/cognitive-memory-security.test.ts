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

  it("rejects library names that escape the memory directory", () => {
    const memory = new CognitiveMemory(config());

    expect(() => memory.switchLibrary("../../escaped")).toThrow(/invalid memory library/i);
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

  it("honors the configured directory and maxNodes", () => {
    const configured = config();
    configured.memory.directory = join(dir, "custom-memory");
    configured.memory.maxNodes = 1;
    const memory = new CognitiveMemory(configured);

    memory.store("first", "thought", []);
    expect(() => memory.store("second", "thought", [])).toThrow(/maxNodes/i);
    expect(existsSync(join(dir, "custom-memory", "default.json"))).toBe(true);
    expect(existsSync(join(dir, ".deep-think", "memory", "default.json"))).toBe(false);
  });

  it("retrieves Chinese memory by related Chinese terms", () => {
    const memory = new CognitiveMemory(config());
    memory.store("自动检查点可以修复持久化状态丢失问题", "conclusion", ["持久化"]);

    const results = memory.query("检查点持久化", 5);
    expect(results).toHaveLength(1);
    expect(results[0]?.node.content).toContain("自动检查点");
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
