import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ThoughtStore } from "../engine/thought-store.js";
import type { CognitiveMemory } from "../engine/cognitive-memory.js";
import type { SessionManager } from "../engine/session-manager.js";
import type { CheckpointService } from "../persistence/checkpoint-service.js";
import type { SessionCheckpointService } from "../persistence/session-checkpoint-service.js";
import type { DeepThinkConfig, ThinkResponse, ThoughtData } from "../types.js";
import { processStageTransition } from "../engine/stage-flow.js";
import { isKnownStrategy } from "../engine/strategy-catalog.js";

interface ThinkToolArgs extends ThoughtData {
  sessionId?: string;
  expectedRevision?: number;
}

interface SessionAwareThinkResponse extends ThinkResponse {
  sessionId: string | null;
  revision: number | null;
}

export function registerThinkTool(
  server: McpServer,
  legacyStore: ThoughtStore,
  config: DeepThinkConfig,
  memory: CognitiveMemory,
  legacyCheckpoints: CheckpointService,
  sessions: SessionManager,
  sessionCheckpoints: SessionCheckpointService,
): void {
  server.registerTool(
    "think",
    {
      title: "Think",
      description: `Record one validated reasoning step. Pass sessionId for file-backed cross-process continuity and expectedRevision for optimistic concurrency. Omitting sessionId uses deprecated process-local legacy state. Strategy/stage, branch, and revision references are validated before mutation.`,
      inputSchema: {
        sessionId: z.string().uuid().optional(),
        expectedRevision: z.number().int().min(0).optional(),
        thought: z.string().min(1),
        nextThoughtNeeded: z.boolean(),
        thoughtNumber: z.number().int().min(1),
        totalThoughts: z.number().int().min(1),
        confidence: z.number().min(0).max(1).optional(),
        tags: z.array(z.string()).optional(),
        assumptions: z.array(z.string()).optional(),
        evidence: z.array(z.string()).optional(),
        isRevision: z.boolean().optional(),
        revisesThought: z.number().int().min(1).optional(),
        branchFromThought: z.number().int().min(1).optional(),
        branchId: z.string().min(1).optional(),
        needsMoreThoughts: z.boolean().optional(),
        strategy: z.string().min(1).optional(),
        dependsOn: z.array(z.number().int().min(1)).optional(),
        stage: z.string().min(1).optional(),
        reasoningQuality: z.enum(["low", "medium", "high"]).optional(),
        meta_thought: z.string().optional(),
      },
      outputSchema: {
        sessionId: z.string().uuid().nullable(),
        revision: z.number().int().min(0).nullable(),
        thoughtNumber: z.number(),
        totalThoughts: z.number(),
        nextThoughtNeeded: z.boolean(),
        branches: z.array(z.string()),
        thoughtHistoryLength: z.number(),
        activeStrategy: z.string().nullable(),
        feedback: z.array(z.string()),
        currentStage: z.string().nullable(),
        nextValidStages: z.array(z.string()),
        stageProgress: z.string().nullable(),
        autoCheckpoint: z.object({
          saved: z.boolean(),
          name: z.string().optional(),
          error: z.string().optional(),
        }),
      },
    },
    async args => {
      const toolArgs = args as ThinkToolArgs;
      try {
        if (toolArgs.sessionId) {
          const outcome = await sessions.mutate(
            toolArgs.sessionId,
            toolArgs.expectedRevision,
            store => executeThink(toolArgs, store, config, memory),
          );
          try {
            const automatic = await sessionCheckpoints.maybeAutoSave(outcome.record);
            outcome.result.autoCheckpoint = automatic;
            if (automatic.saved) {
              outcome.result.feedback.push(`Automatic checkpoint saved: ${automatic.name}`);
            }
          } catch (checkpointError) {
            const message = checkpointError instanceof Error ? checkpointError.message : String(checkpointError);
            outcome.result.autoCheckpoint = { saved: false, error: message };
            outcome.result.feedback.push(`Automatic checkpoint failed: ${message}`);
          }
          return success({
            ...outcome.result,
            sessionId: outcome.record.sessionId,
            revision: outcome.record.revision,
          });
        }

        const response = await executeThink(toolArgs, legacyStore, config, memory, legacyCheckpoints);
        response.feedback.unshift("Deprecated legacy state: pass sessionId for cross-process continuity and isolation.");
        return success({ ...response, sessionId: null, revision: null });
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
    },
  );
}

async function executeThink(
  args: ThinkToolArgs,
  store: ThoughtStore,
  config: DeepThinkConfig,
  memory: CognitiveMemory,
  checkpoints?: CheckpointService,
): Promise<ThinkResponse> {
  const feedback: string[] = [];
  const previousStrategy = store.getActiveStrategy();
  if (args.strategy && !isKnownStrategy(config, args.strategy)) {
    throw new Error(`Unknown strategy: ${args.strategy}. Use strategize(operation: "list") to see available strategies.`);
  }

  const activeStrategy = args.strategy ?? previousStrategy;
  const strategyChanged = args.strategy !== undefined && args.strategy !== previousStrategy;
  const prospectiveStageState = strategyChanged
    ? { currentStage: null, stageHistory: [] }
    : store.getStageState();
  if (args.stage && !activeStrategy) throw new Error("stage requires an active strategy");

  const stageResult = activeStrategy
    ? processStageTransition(activeStrategy, args.stage, prospectiveStageState)
    : null;
  if (args.stage && stageResult?.stageWarning) throw new Error(stageResult.stageWarning);

  const hasBranchSource = args.branchFromThought !== undefined;
  const hasBranchId = args.branchId !== undefined;
  if (hasBranchSource !== hasBranchId) {
    throw new Error("branchFromThought and branchId must be provided together");
  }
  if (hasBranchSource && !store.getThought(args.branchFromThought!)) {
    throw new Error(`Branch source thought not found: ${args.branchFromThought}`);
  }

  const hasRevision = args.isRevision === true;
  const hasRevisionTarget = args.revisesThought !== undefined;
  if (hasRevision !== hasRevisionTarget) {
    throw new Error("isRevision=true and revisesThought must be provided together");
  }
  if (hasRevisionTarget && !store.getThought(args.revisesThought!)) {
    throw new Error(`Revision target thought not found: ${args.revisesThought}`);
  }

  if (strategyChanged) store.setActiveStrategy(args.strategy!);
  const stored = store.addThought(args);
  if (args.stage && stageResult?.currentStage) store.advanceStage(stageResult.currentStage);
  const history = store.getHistory();

  if (memory.isEnabled() && config.memory.autoRecall) {
    const recalled = await memory.query(args.thought, 3, config.memory.library);
    if (recalled.length > 0) {
      const summary = recalled.map(result =>
        `[${result.node.type}] ${result.node.content.slice(0, 100)}${result.node.content.length > 100 ? "..." : ""} (score: ${Math.round(result.score * 100)}%)`
      ).join("\n  ");
      feedback.push(`Memory recall (${recalled.length} related nodes):\n  ${summary}`);
    }
  }

  let currentStage: string | null = null;
  let nextValidStages: string[] = [];
  let stageProgress: string | null = null;
  if (stageResult) {
    if (stageResult.stageWarning) feedback.push(stageResult.stageWarning);
    currentStage = stageResult.currentStage ?? store.getStageState().currentStage;
    nextValidStages = stageResult.nextValidStages;
    stageProgress = stageResult.stageProgress;
    if (stageResult.stageDescription && !stageResult.stageWarning) {
      feedback.push(`Stage "${currentStage}": ${stageResult.stageDescription}`);
    }
    if (nextValidStages.length === 0 && currentStage) {
      feedback.push(`Strategy "${activeStrategy}" has reached its final stage. Consider reflecting on the complete chain.`);
    }
  }

  if (history.length > config.thinking.maxThoughts * 0.8) {
    feedback.push(`Approaching thought limit (${history.length}/${config.thinking.maxThoughts}). Consider reflecting or concluding.`);
  }
  if (args.confidence !== undefined && args.confidence < config.thinking.confidenceThreshold) {
    feedback.push(`Confidence ${args.confidence.toFixed(2)} is below the configured threshold ${config.thinking.confidenceThreshold.toFixed(2)}.`);
  }
  if (history.length >= 3) {
    const recent = history.slice(-3);
    const confidences = recent.map(thought => thought.confidence).filter((value): value is number => value !== undefined);
    if (confidences.length >= 2 && confidences[confidences.length - 1]! - confidences[0]! < -0.3) {
      feedback.push("Confidence has dropped significantly in recent thoughts. Consider using 'reflect' to analyze the chain.");
    }
  }
  if (history.length >= 5 && history.every(thought => !thought.tags?.length)) {
    feedback.push("Tip: Adding tags to thoughts improves the quality of 'reflect' analysis.");
  }
  if (history.length >= 2 && !args.reasoningQuality) {
    const missing = history.slice(-3).filter(thought => thought.reasoningQuality === undefined);
    if (missing.length >= 2) {
      feedback.push("Tip: Include reasoningQuality (high/medium/low) with each thought to unlock meta-cognitive analysis in reflect.");
    }
  }
  if (history.length >= 3) {
    const qualities = history.slice(-3).map(thought => thought.reasoningQuality).filter(Boolean);
    if (qualities.length >= 2 && qualities.every(quality => quality === "low")) {
      feedback.push("Multiple consecutive low-quality self-assessments. Consider pausing to reflect or switching strategy.");
    }
  }

  if (memory.isEnabled() && config.memory.autoStore) {
    const nodeType = args.confidence !== undefined && args.confidence >= 0.8 ? "conclusion" : "thought";
    await memory.store(args.thought, nodeType, args.tags ?? [], stored.thoughtNumber, config.memory.library);
  }

  let autoCheckpoint: ThinkResponse["autoCheckpoint"] = { saved: false };
  if (checkpoints) {
    try {
      autoCheckpoint = await checkpoints.maybeAutoSave();
      if (autoCheckpoint.saved) feedback.push(`Automatic checkpoint saved: ${autoCheckpoint.name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      autoCheckpoint = { saved: false, error: message };
      feedback.push(`Automatic checkpoint failed: ${message}`);
    }
  }

  return {
    thoughtNumber: stored.thoughtNumber,
    totalThoughts: stored.totalThoughts,
    nextThoughtNeeded: stored.nextThoughtNeeded,
    branches: store.getBranchIds(),
    thoughtHistoryLength: history.length,
    activeStrategy: store.getActiveStrategy(),
    feedback,
    currentStage,
    nextValidStages,
    stageProgress,
    autoCheckpoint,
  };
}

function success(response: SessionAwareThinkResponse) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
    structuredContent: response as unknown as Record<string, unknown>,
  };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
