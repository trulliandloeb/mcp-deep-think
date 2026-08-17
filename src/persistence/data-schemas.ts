import { z } from "zod";
import type { CheckpointData, MemoryNode } from "../types.js";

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
  nodes: z.array(memoryNodeSchema),
  meta: z.object({
    created: z.string(),
    lastModified: z.string(),
  }),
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

export function parseLibraryData(value: unknown): { nodes: MemoryNode[]; meta: { created: string; lastModified: string } } {
  const result = librarySchema.safeParse(value);
  if (!result.success) {
    throw new Error(`Invalid memory library data: ${formatIssues(result.error)}`);
  }
  return result.data;
}
