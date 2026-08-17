import { z } from "zod";
import type { CheckpointData, MemoryNode, SessionRecord } from "../types.js";

const storedThoughtSchema = z.object({
  thought: z.string(),
  thoughtNumber: z.number().int().min(1),
  totalThoughts: z.number().int().min(1),
  nextThoughtNeeded: z.boolean(),
  timestamp: z.string(),
  sessionId: z.string(),
}).passthrough();

const stageStateSchema = z.object({
  currentStage: z.string().nullable(),
  stageHistory: z.array(z.string()),
});

const checkpointSchema = z.object({
  name: z.string(),
  timestamp: z.string(),
  sessionId: z.string(),
  thoughtHistory: z.array(storedThoughtSchema),
  branches: z.record(z.array(storedThoughtSchema)),
  activeStrategy: z.string().nullable(),
  stageState: stageStateSchema.optional().default({ currentStage: null, stageHistory: [] }),
  metadata: z.record(z.unknown()),
});

const memoryConnectionSchema = z.object({
  targetId: z.string(),
  relation: z.enum(["supports", "contradicts", "refines", "depends-on", "generalizes", "exemplifies"]),
});

const memoryNodeSchema = z.object({
  id: z.string(),
  type: z.enum(["thought", "hypothesis", "evidence", "conclusion"]),
  content: z.string(),
  tags: z.array(z.string()),
  connections: z.array(memoryConnectionSchema),
  timestamp: z.string(),
  sourceThought: z.number().int().min(1).optional(),
});

const librarySchema = z.object({
  schemaVersion: z.literal(1).optional().default(1),
  revision: z.number().int().min(0).optional().default(0),
  nodes: z.array(memoryNodeSchema),
  meta: z.object({
    created: z.string(),
    lastModified: z.string(),
  }),
});

const sessionRecordSchema = z.object({
  schemaVersion: z.literal(1),
  sessionId: z.string().uuid(),
  name: z.string().max(128).nullable(),
  projectNamespace: z.string().max(128).nullable(),
  revision: z.number().int().min(0),
  createdAt: z.string(),
  updatedAt: z.string(),
  thoughtHistory: z.array(storedThoughtSchema),
  branches: z.record(z.array(storedThoughtSchema)),
  activeStrategy: z.string().nullable(),
  stageState: stageStateSchema,
});

function formatIssues(error: z.ZodError): string {
  return error.issues.map(issue => `${issue.path.join(".") || "root"}: ${issue.message}`).join("; ");
}

export function parseCheckpointData(value: unknown): CheckpointData {
  const result = checkpointSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid checkpoint data: ${formatIssues(result.error)}`);
  }
  return result.data as CheckpointData;
}

export function parseLibraryData(value: unknown): {
  schemaVersion: 1;
  revision: number;
  nodes: MemoryNode[];
  meta: { created: string; lastModified: string };
} {
  const result = librarySchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid memory library data: ${formatIssues(result.error)}`);
  }
  return result.data;
}

export function parseSessionRecord(value: unknown): SessionRecord {
  const result = sessionRecordSchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid session data: ${formatIssues(result.error)}`);
  }
  return result.data as SessionRecord;
}
