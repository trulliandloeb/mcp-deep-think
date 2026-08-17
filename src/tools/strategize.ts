import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ThoughtStore } from "../engine/thought-store.js";
import type { SessionManager } from "../engine/session-manager.js";
import type { DeepThinkConfig } from "../types.js";
import { getAllStrategies } from "../engine/strategy-catalog.js";
import { getStageInfo, hasStageFlow } from "../engine/stage-flow.js";

export function registerStrategizeTool(
  server: McpServer,
  legacyStore: ThoughtStore,
  config: DeepThinkConfig,
  sessions: SessionManager,
): void {
  server.registerTool(
    "strategize",
    {
      title: "Strategize",
      description: "List strategies or get/set the strategy for one explicit reasoning session. Omitting sessionId uses deprecated process-local legacy state.",
      inputSchema: {
        operation: z.enum(["set", "get", "list"]),
        strategy: z.string().min(1).optional(),
        sessionId: z.string().uuid().optional(),
        expectedRevision: z.number().int().min(0).optional(),
      },
    },
    async args => {
      try {
        if (args.operation === "list") {
          return success({ strategies: listStrategies(config) });
        }

        if (args.sessionId) {
          if (args.operation === "get") {
            const outcome = await sessions.read(args.sessionId, store => getStrategy(store, config));
            return success({ ...outcome.result, sessionId: outcome.record.sessionId, revision: outcome.record.revision });
          }
          if (!args.strategy) return error("set requires a strategy name");
          const outcome = await sessions.mutate(args.sessionId, args.expectedRevision, store =>
            setStrategy(store, config, args.strategy!),
          );
          return success({ ...outcome.result, sessionId: outcome.record.sessionId, revision: outcome.record.revision });
        }

        if (args.operation === "get") {
          return success({
            ...getStrategy(legacyStore, config),
            sessionId: null,
            revision: null,
            warning: "Deprecated legacy state: pass sessionId for persistence and isolation.",
          });
        }
        if (!args.strategy) return error("set requires a strategy name");
        return success({
          ...setStrategy(legacyStore, config, args.strategy),
          sessionId: null,
          revision: null,
          warning: "Deprecated legacy state: pass sessionId for persistence and isolation.",
        });
      } catch (caught) {
        return error(caught instanceof Error ? caught.message : String(caught));
      }
    },
  );
}

function listStrategies(config: DeepThinkConfig) {
  return getAllStrategies(config).map(strategy => {
    const stageInfo = getStageInfo(strategy.name);
    return {
      name: strategy.name,
      description: strategy.description,
      whenToUse: strategy.whenToUse,
      hasStageFlow: hasStageFlow(strategy.name),
      stages: stageInfo?.stages ?? null,
    };
  });
}

function getStrategy(store: ThoughtStore, config: DeepThinkConfig) {
  const active = store.getActiveStrategy();
  if (!active) return { activeStrategy: null, message: "No strategy active. Use 'set' to activate one." };
  const strategy = getAllStrategies(config).find(candidate => candidate.name === active);
  const stageInfo = getStageInfo(active);
  const stageState = store.getStageState();
  return {
    activeStrategy: strategy ?? { name: active, description: "Unknown strategy" },
    stageFlow: stageInfo ? {
      stages: stageInfo.stages,
      descriptions: stageInfo.descriptions,
      currentStage: stageState.currentStage,
      stageHistory: stageState.stageHistory,
    } : null,
  };
}

function setStrategy(store: ThoughtStore, config: DeepThinkConfig, name: string) {
  const strategy = getAllStrategies(config).find(candidate => candidate.name === name);
  if (!strategy) throw new Error(`Unknown strategy: ${name}. Use 'list' to see available strategies.`);
  store.setActiveStrategy(name);
  const stageInfo = getStageInfo(name);
  return {
    activated: name,
    steps: strategy.steps,
    guidingQuestions: strategy.guidingQuestions,
    stageFlow: stageInfo ? {
      stages: stageInfo.stages,
      descriptions: stageInfo.descriptions,
      startWith: stageInfo.stages[0],
      hint: `Use think(stage: "${stageInfo.stages[0]}") to begin the guided flow.`,
    } : null,
  };
}

function success(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function error(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
