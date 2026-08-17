import { z } from "zod";
import type { DeepThinkConfig } from "../types.js";
import { SAFE_LOGICAL_NAME_PATTERN } from "../persistence/safe-json-file.js";

const projectSchema = z.object({
  name: z.string(),
  type: z.string(),
  language: z.string(),
  description: z.string(),
}).strict();

const thinkingSchema = z.object({
  defaultStrategy: z.string().nullable(),
  maxThoughts: z.number().int().min(1),
  autoCheckpointEvery: z.number().int().min(1),
  confidenceThreshold: z.number().min(0).max(1),
}).strict();

const practicesSchema = z.object({
  rules: z.array(z.string()),
  antiPatterns: z.array(z.string()),
  reviewChecklist: z.array(z.string()),
}).strict();

const customStrategySchema = z.object({
  name: z.string().regex(SAFE_LOGICAL_NAME_PATTERN, "must be a safe logical name"),
  description: z.string().min(1),
  steps: z.array(z.string().min(1)).min(1),
  checkpoints: z.array(z.string()).default([]),
}).strict();

const strategiesSchema = z.object({
  custom: z.array(customStrategySchema),
}).strict();

const reflectionSchema = z.object({
  alwaysCheck: z.array(z.string()),
  circularThreshold: z.number().min(0).max(1),
  contradictionSensitivity: z.enum(["low", "medium", "high"]),
}).strict();

const persistenceSchema = z.object({
  directory: z.string().min(1),
  stateDirectory: z.string().min(1),
  maxCheckpoints: z.number().int().min(1),
  autoSave: z.boolean(),
  lockTimeoutMs: z.number().int().min(50).max(60_000),
  staleLockMs: z.number().int().min(1000).max(3_600_000),
}).strict();

const memorySchema = z.object({
  enabled: z.boolean(),
  library: z.string().regex(SAFE_LOGICAL_NAME_PATTERN, "must be a safe logical name"),
  autoStore: z.boolean(),
  autoRecall: z.boolean(),
  directory: z.string().min(1),
  maxNodes: z.number().int().min(1).max(100_000),
}).strict();

const fullConfigSchema = z.object({
  project: projectSchema,
  thinking: thinkingSchema,
  practices: practicesSchema,
  strategies: strategiesSchema,
  reflection: reflectionSchema,
  persistence: persistenceSchema,
  memory: memorySchema,
}).strict();

const partialConfigSchema = z.object({
  $schema: z.string().optional(),
  project: projectSchema.partial().optional(),
  thinking: thinkingSchema.partial().optional(),
  practices: practicesSchema.partial().optional(),
  strategies: z.object({ custom: z.array(customStrategySchema).optional() }).strict().optional(),
  reflection: reflectionSchema.partial().optional(),
  persistence: persistenceSchema.partial().optional(),
  memory: memorySchema.partial().optional(),
}).strict();

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map(issue => `${issue.path.join(".") || "root"}: ${issue.message}`)
    .join("; ");
}

export function parsePartialConfig(value: unknown): Partial<DeepThinkConfig> {
  const result = partialConfigSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid configuration: ${formatIssues(result.error)}`);
  }
  const { $schema: _schema, ...config } = result.data;
  return config as Partial<DeepThinkConfig>;
}

export function parseFullConfig(value: unknown): DeepThinkConfig {
  const result = fullConfigSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid merged configuration: ${formatIssues(result.error)}`);
  }
  return result.data as DeepThinkConfig;
}
