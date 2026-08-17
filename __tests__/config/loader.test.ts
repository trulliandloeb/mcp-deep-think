import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { fileURLToPath } from "url";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { loadConfig } from "../../src/config/loader.js";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";

describe("loadConfig", () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(tmpdir(), `mcp-dt-cfg-${randomUUID()}`);
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  it("returns safe defaults rooted at the config directory", () => {
    const config = loadConfig(join(testDir, "nonexistent.json"));

    expect(config.memory.enabled).toBe(false);
    expect(config.memory.directory).toBe(join(testDir, ".deep-think", "memory"));
    expect(config.persistence.directory).toBe(join(testDir, ".deep-think", "sessions"));
    expect(config.persistence.stateDirectory).toBe(join(testDir, ".deep-think", "state"));
    expect(config.memory.maxNodes).toBe(1000);
  });

  it("loads and merges partial config while preserving defaults", () => {
    const configPath = join(testDir, ".deep-think.json");
    writeFileSync(configPath, JSON.stringify({
      $schema: "https://example.invalid/schema.json",
      project: { name: "test-api" },
      thinking: { maxThoughts: 30 },
      memory: {
        enabled: true,
        directory: "state/memory",
        maxNodes: 25,
      },
      persistence: { directory: "state/sessions" },
    }));

    const config = loadConfig(configPath);
    expect(config.project.name).toBe("test-api");
    expect(config.thinking.maxThoughts).toBe(30);
    expect(config.thinking.autoCheckpointEvery).toBe(DEFAULT_CONFIG.thinking.autoCheckpointEvery);
    expect(config.memory.enabled).toBe(true);
    expect(config.memory.maxNodes).toBe(25);
    expect(config.memory.directory).toBe(join(testDir, "state", "memory"));
    expect(config.persistence.directory).toBe(join(testDir, "state", "sessions"));
  });

  it("loads practices and custom strategies", () => {
    const configPath = join(testDir, ".deep-think.json");
    writeFileSync(configPath, JSON.stringify({
      practices: {
        rules: ["Always validate inputs"],
        antiPatterns: ["Never use eval"],
      },
      strategies: {
        custom: [{
          name: "api-design",
          description: "Design an API endpoint",
          steps: ["Define resource", "Choose methods"],
          checkpoints: ["after schema"],
        }],
      },
    }));

    const config = loadConfig(configPath);
    expect(config.practices.rules).toEqual(["Always validate inputs"]);
    expect(config.practices.antiPatterns).toEqual(["Never use eval"]);
    expect(config.strategies.custom[0]?.name).toBe("api-design");
  });

  it("fails closed for invalid JSON", () => {
    const configPath = join(testDir, ".deep-think.json");
    writeFileSync(configPath, "not valid json {{{");

    expect(() => loadConfig(configPath)).toThrow(/failed to parse configuration/i);
  });

  it.each([
    [{ memory: { enabled: "false" } }, "memory.enabled"],
    [{ memory: { maxNodes: 0 } }, "memory.maxNodes"],
    [{ persistence: { maxCheckpoints: 0 } }, "persistence.maxCheckpoints"],
    [{ persistence: { lockTimeoutMs: 0 } }, "persistence.lockTimeoutMs"],
    [{ persistence: { staleLockMs: 0 } }, "persistence.staleLockMs"],
    [{ thinking: { autoCheckpointEvery: -1 } }, "thinking.autoCheckpointEvery"],
    [{ strategies: { custom: {} } }, "strategies.custom"],
    [{ unknownSection: {} }, "unknownSection"],
  ])("rejects invalid configuration %#", (input, field) => {
    const configPath = join(testDir, ".deep-think.json");
    writeFileSync(configPath, JSON.stringify(input));

    expect(() => loadConfig(configPath)).toThrow(new RegExp(field.replace(".", "\\."), "i"));
  });

  it.each(["../outside", ".", resolve(tmpdir(), "mcp-dt-absolute-outside")])(
    "rejects storage directories outside the config root: %s",
    directory => {
      const configPath = join(testDir, ".deep-think.json");
      writeFileSync(configPath, JSON.stringify({ persistence: { directory } }));

      expect(() => loadConfig(configPath)).toThrow(/persistence\.directory.*config root/i);
    },
  );

  it("publishes a memory JSON schema consistent with runtime defaults", () => {
    const schemaPath = fileURLToPath(new URL("../../schema.json", import.meta.url));
    const schema = JSON.parse(readFileSync(schemaPath, "utf-8"));
    const memory = schema.properties.memory.properties;

    expect(memory.enabled.default).toBe(DEFAULT_CONFIG.memory.enabled);
    expect(memory.directory.default).toBe(DEFAULT_CONFIG.memory.directory);
    expect(memory.maxNodes.default).toBe(DEFAULT_CONFIG.memory.maxNodes);
    expect(schema.properties.memory.additionalProperties).toBe(false);
  });

  it("supports an environment override and anchors paths to that config", () => {
    const nested = join(testDir, "project-a");
    mkdirSync(nested);
    const configPath = join(nested, "custom-config.json");
    writeFileSync(configPath, JSON.stringify({ project: { name: "env-override" } }));

    const originalEnv = process.env.MCP_DEEP_THINK_CONFIG;
    process.env.MCP_DEEP_THINK_CONFIG = configPath;
    try {
      const config = loadConfig();
      expect(config.project.name).toBe("env-override");
      expect(config.persistence.directory).toBe(join(nested, ".deep-think", "sessions"));
    } finally {
      if (originalEnv === undefined) delete process.env.MCP_DEEP_THINK_CONFIG;
      else process.env.MCP_DEEP_THINK_CONFIG = originalEnv;
    }
  });
});
