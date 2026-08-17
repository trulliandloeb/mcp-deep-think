import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ThoughtStore } from "../engine/thought-store.js";
import type { SessionManager } from "../engine/session-manager.js";
import type { DeepThinkConfig, ReflectionResult } from "../types.js";
import { Analyzer } from "../engine/analyzer.js";
import { ExportEngine } from "../engine/exporter.js";

interface ReflectArgs {
  sessionId?: string;
  focus?: "all" | "progress" | "contradictions" | "gaps" | "patterns" | "meta-cognition";
  format?: "json" | "markdown" | "mermaid";
}

export function registerReflectTool(
  server: McpServer,
  legacyStore: ThoughtStore,
  config: DeepThinkConfig,
  sessions: SessionManager,
): void {
  const analyzer = new Analyzer(config);
  const exporter = new ExportEngine();

  server.registerTool(
    "reflect",
    {
      title: "Reflect",
      description: "Analyze or export one reasoning session. Pass sessionId for isolated persisted state; omission reads deprecated process-local legacy state.",
      inputSchema: {
        sessionId: z.string().uuid().optional(),
        focus: z.enum(["all", "progress", "contradictions", "gaps", "patterns", "meta-cognition"]).optional(),
        format: z.enum(["json", "markdown", "mermaid"]).optional(),
      },
    },
    async args => {
      const reflectArgs = args as ReflectArgs;
      try {
        if (reflectArgs.sessionId) {
          const outcome = await sessions.read(reflectArgs.sessionId, store =>
            executeReflect(store, analyzer, exporter, reflectArgs),
          );
          return formatResult(outcome.result, outcome.record.sessionId, outcome.record.revision);
        }
        const result = executeReflect(legacyStore, analyzer, exporter, reflectArgs);
        if (typeof result !== "string") {
          result.suggestions.unshift("Deprecated legacy state: pass sessionId for cross-process continuity and isolation.");
        }
        return formatResult(result, null, null);
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
    },
  );
}

function executeReflect(
  store: ThoughtStore,
  analyzer: Analyzer,
  exporter: ExportEngine,
  args: ReflectArgs,
): ReflectionResult | string {
  const history = store.getHistory();
  if (history.length === 0) {
    return {
      summary: "No thoughts to reflect on yet.",
      patterns: [],
      suggestions: ["Start thinking first using the 'think' tool."],
      practiceViolations: [],
      progress: {
        totalThoughts: 0,
        uniqueTopics: 0,
        branchesExplored: 0,
        averageConfidence: null,
        confidenceTrend: "unknown",
        estimatedCompletion: 0,
      },
    };
  }

  const result = analyzer.analyze(
    history,
    store.getBranches(),
    store.getActiveStrategy(),
    args.focus ?? "all",
  );
  if (args.format === "markdown") {
    return exporter.toMarkdown(history, store.getBranches(), result, store.getActiveStrategy()).content;
  }
  if (args.format === "mermaid") {
    return exporter.toMermaid(history, store.getBranches()).content;
  }
  return result;
}

function formatResult(result: ReflectionResult | string, sessionId: string | null, revision: number | null) {
  if (typeof result === "string") {
    return {
      content: [{ type: "text" as const, text: result }],
      structuredContent: { sessionId, revision },
    };
  }
  const response = { ...result, sessionId, revision };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }],
    structuredContent: response as unknown as Record<string, unknown>,
  };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
