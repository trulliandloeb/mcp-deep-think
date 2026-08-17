import { existsSync, readFileSync } from "fs";
import { dirname, isAbsolute, relative, resolve, sep } from "path";
import type { DeepThinkConfig } from "../types.js";
import { DEFAULT_CONFIG } from "./schema.js";
import { parseFullConfig, parsePartialConfig } from "./validation.js";

export function loadConfig(configPath?: string): DeepThinkConfig {
  const path = resolve(
    configPath
      ?? process.env.MCP_DEEP_THINK_CONFIG
      ?? resolve(process.cwd(), ".deep-think.json"),
  );
  const configRoot = dirname(path);

  let overrides: Partial<DeepThinkConfig> = {};
  if (existsSync(path)) {
    let raw: string;
    try {
      raw = readFileSync(path, "utf-8");
    } catch (error) {
      throw new Error(`Failed to read configuration at ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Failed to parse configuration at ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    overrides = parsePartialConfig(parsed);
  }

  const config = parseFullConfig(mergeConfig(structuredClone(DEFAULT_CONFIG), overrides));
  config.persistence.directory = resolveStorageDirectory(
    configRoot,
    config.persistence.directory,
    "persistence.directory",
  );
  config.persistence.stateDirectory = resolveStorageDirectory(
    configRoot,
    config.persistence.stateDirectory,
    "persistence.stateDirectory",
  );
  config.memory.directory = resolveStorageDirectory(
    configRoot,
    config.memory.directory,
    "memory.directory",
  );
  return config;
}

function resolveStorageDirectory(configRoot: string, configuredPath: string, label: string): string {
  const root = resolve(configRoot);
  const target = resolve(root, configuredPath);
  const rel = relative(root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Invalid ${label}: storage directory must be a child of the config root '${root}'.`);
  }
  return target;
}

function mergeConfig(defaults: DeepThinkConfig, overrides: Partial<DeepThinkConfig>): DeepThinkConfig {
  return {
    project: { ...defaults.project, ...overrides.project },
    thinking: { ...defaults.thinking, ...overrides.thinking },
    practices: {
      rules: overrides.practices?.rules ?? defaults.practices.rules,
      antiPatterns: overrides.practices?.antiPatterns ?? defaults.practices.antiPatterns,
      reviewChecklist: overrides.practices?.reviewChecklist ?? defaults.practices.reviewChecklist,
    },
    strategies: {
      custom: overrides.strategies?.custom ?? defaults.strategies.custom,
    },
    reflection: { ...defaults.reflection, ...overrides.reflection },
    persistence: { ...defaults.persistence, ...overrides.persistence },
    memory: { ...defaults.memory, ...overrides.memory },
  };
}
