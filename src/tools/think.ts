import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ThoughtStore } from "../engine/thought-store.js";
import type { CognitiveMemory } from "../engine/cognitive-memory.js";
import type { CheckpointService } from "../persistence/checkpoint-service.js";
import type { DeepThinkConfig, ThinkResponse } from "../types.js";
import { processStageTransition } from "../engine/stage-flow.js";

export function registerThinkTool(
  server: McpServer,
  store: ThoughtStore,
  config: DeepThinkConfig,
  memory: CognitiveMemory,
  checkpoints: CheckpointService,
): void {
  server.registerTool(
    "think",
    {
      title: "Think",
      description: `Record a reasoning step in a structured thought chain. Enhanced replacement for sequential thinking.

This tool helps analyze problems through a flexible, persistent thinking process that adapts and evolves.
Each thought can build on, question, or revise previous insights as understanding deepens.

When to use:
- Breaking down complex problems into steps
- Planning and design with room for revision
- Analysis that might need course correction
- Problems where the full scope isn't clear initially
- Tasks needing persistent context across sessions

Enhanced features beyond sequential thinking:
- Confidence tracking (0-1) on each thought
- Semantic tags for cross-thought analysis
- Assumptions and evidence tracking
- Strategy-guided thinking with stage flow
- Reasoning quality self-assessment
- Active feedback on reasoning patterns

Parameters:
- thought: Your current thinking step (analysis, revision, question, realization, hypothesis)
- nextThoughtNeeded: True if more thinking needed, even past the estimated end
- thoughtNumber: Current position in sequence (1-indexed)
- totalThoughts: Current estimate of thoughts needed (adjustable up/down)
- confidence: How confident you are in this step (0-1, optional)
- tags: Semantic labels for this thought (optional)
- assumptions: Explicit assumptions being made (optional)
- evidence: Supporting evidence or references (optional)
- stage: Current stage in the active strategy flow (optional, see strategize)
- reasoningQuality: Self-rate this step as "high", "medium", or "low" (RECOMMENDED — enables meta-cognitive analysis in reflect)
- meta_thought: [Experimental] Reflect on your own reasoning process — note uncertainty, biases, or assumptions you're aware of (optional)
- isRevision: Whether this revises previous thinking
- revisesThought: Which thought number is being reconsidered
- branchFromThought: Branching point thought number
- branchId: Branch identifier
- needsMoreThoughts: Signal to extend beyond totalThoughts

You should:
1. Start with an initial estimate of thoughts needed, but adjust freely
2. Track confidence — it helps the reflect tool detect issues
3. Tag thoughts for better cross-thought analysis
4. Make assumptions explicit — they're checked during reflection
5. Use stage to follow the active strategy's guided flow
6. Always include reasoningQuality — it powers meta-cognitive analysis in reflect
7. Use meta_thought when you notice uncertainty or potential bias in your reasoning
8. Only set nextThoughtNeeded to false when truly satisfied

Output includes currentStage, nextValidStages (allowed transitions), and stageProgress (e.g. "3/7") to guide your flow.`,
      inputSchema: {
        thought: z.string().describe("Your current thinking step"),
        nextThoughtNeeded: z.boolean().describe("Whether another thought step is needed"),
        thoughtNumber: z.number().int().min(1).describe("Current thought number"),
        totalThoughts: z.number().int().min(1).describe("Estimated total thoughts needed"),
        confidence: z.number().min(0).max(1).optional().describe("Confidence in this step (0-1)"),
        tags: z.array(z.string()).optional().describe("Semantic tags for this thought"),
        assumptions: z.array(z.string()).optional().describe("Assumptions being made"),
        evidence: z.array(z.string()).optional().describe("Supporting evidence"),
        isRevision: z.boolean().optional().describe("Whether this revises previous thinking"),
        revisesThought: z.number().int().min(1).optional().describe("Which thought is being reconsidered"),
        branchFromThought: z.number().int().min(1).optional().describe("Branching point thought number"),
        branchId: z.string().optional().describe("Branch identifier"),
        needsMoreThoughts: z.boolean().optional().describe("If more thoughts are needed beyond estimate"),
        strategy: z.string().optional().describe("Reasoning strategy to apply"),
        dependsOn: z.array(z.number().int().min(1)).optional().describe("Thought numbers this depends on"),
        // Sprint 1: Stage flow + Meta-cognition
        stage: z.string().optional().describe("Current stage in the active strategy flow (see strategize for available stages)"),
        reasoningQuality: z.enum(["low", "medium", "high"]).optional().describe("Rate this step: high/medium/low. Recommended — enables meta-cognitive reflection."),
        // Sprint 2: Experimental meta-thought
        meta_thought: z.string().optional().describe("[Experimental] Reflect on your own reasoning — note uncertainty, biases, or assumptions you're aware of."),
      },
      outputSchema: {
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
    async (args) => {
      if (args.strategy) {
        store.setActiveStrategy(args.strategy);
      }

      const stored = store.addThought(args);
      const history = store.getHistory();
      const feedback: string[] = [];

      // --- Auto-recall from cognitive memory ---
      if (memory.isEnabled() && config.memory.autoRecall) {
        const recalled = memory.query(args.thought, 3);
        if (recalled.length > 0) {
          const recallSummary = recalled.map(r =>
            `[${r.node.type}] ${r.node.content.slice(0, 100)}${r.node.content.length > 100 ? '...' : ''} (score: ${Math.round(r.score * 100)}%)`
          ).join('\n  ');
          feedback.push(`Memory recall (${recalled.length} related nodes):\n  ${recallSummary}`);
        }
      }

      // --- Stage flow processing ---
      let currentStage: string | null = null;
      let nextValidStages: string[] = [];
      let stageProgress: string | null = null;

      const activeStrategy = store.getActiveStrategy();
      if (activeStrategy) {
        const stageResult = processStageTransition(
          activeStrategy,
          args.stage,
          store.getStageState()
        );

        // Advance stage if valid (no warning = valid transition)
        if (stageResult.stageWarning) {
          feedback.push(stageResult.stageWarning);
        } else if (args.stage && stageResult.currentStage) {
          store.advanceStage(stageResult.currentStage);
        }

        currentStage = stageResult.currentStage ?? store.getStageState().currentStage;
        nextValidStages = stageResult.nextValidStages;
        stageProgress = stageResult.stageProgress;

        // Hint stage description for next stage
        if (stageResult.stageDescription && !stageResult.stageWarning) {
          feedback.push(`Stage "${currentStage}": ${stageResult.stageDescription}`);
        }

        // Terminal stage reached
        if (nextValidStages.length === 0 && currentStage) {
          feedback.push(`Strategy "${activeStrategy}" has reached its final stage. Consider reflecting on the complete chain.`);
        }
      }

      // --- Existing feedback ---

      // Chain length warning
      if (history.length > config.thinking.maxThoughts * 0.8) {
        feedback.push(`Approaching thought limit (${history.length}/${config.thinking.maxThoughts}). Consider reflecting or concluding.`);
      }

      // Confidence dropping
      if (history.length >= 3) {
        const recent = history.slice(-3);
        const confidences = recent.map(t => t.confidence).filter((c): c is number => c !== undefined);
        if (confidences.length >= 2) {
          const trend = confidences[confidences.length - 1]! - confidences[0]!;
          if (trend < -0.3) {
            feedback.push("Confidence has dropped significantly in recent thoughts. Consider using 'reflect' to analyze the chain.");
          }
        }
      }

      // No tags being used
      if (history.length >= 5 && history.every(t => !t.tags || t.tags.length === 0)) {
        feedback.push("Tip: Adding tags to thoughts improves the quality of 'reflect' analysis.");
      }

      // --- reasoning_quality feedback ---

      // Nudge: remind to include reasoningQuality if missing from recent thoughts
      if (history.length >= 2 && !args.reasoningQuality) {
        const recentWithout = history.slice(-3).filter(t => t.reasoningQuality === undefined);
        if (recentWithout.length >= 2) {
          feedback.push("Tip: Include reasoningQuality (high/medium/low) with each thought to unlock meta-cognitive analysis in reflect.");
        }
      }

      if (history.length >= 3) {
        const recentQualities = history.slice(-3)
          .map(t => t.reasoningQuality)
          .filter((q): q is 'low' | 'medium' | 'high' => q !== undefined);
        if (recentQualities.length >= 2 && recentQualities.every(q => q === 'low')) {
          feedback.push("Multiple consecutive low-quality self-assessments. Consider pausing to reflect or switching strategy.");
        }
      }

      // --- Auto-store to cognitive memory ---
      if (memory.isEnabled() && config.memory.autoStore) {
        const nodeType = args.confidence !== undefined && args.confidence >= 0.8 ? 'conclusion' as const : 'thought' as const;
        memory.store(args.thought, nodeType, args.tags ?? [], stored.thoughtNumber);
      }

      let autoCheckpoint: ThinkResponse["autoCheckpoint"] = { saved: false };
      try {
        autoCheckpoint = await checkpoints.maybeAutoSave();
        if (autoCheckpoint.saved) {
          feedback.push(`Automatic checkpoint saved: ${autoCheckpoint.name}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        autoCheckpoint = { saved: false, error: message };
        feedback.push(`Automatic checkpoint failed: ${message}`);
      }

      const response: ThinkResponse = {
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

      return {
        content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
        structuredContent: response as unknown as Record<string, unknown>,
      };
    }
  );
}
