import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CognitiveMemory } from "../engine/cognitive-memory.js";
import type { DeepThinkConfig } from "../types.js";
import { SAFE_LOGICAL_NAME_PATTERN } from "../persistence/safe-json-file.js";

export function registerMemoryTool(server: McpServer, memory: CognitiveMemory, _config: DeepThinkConfig): void {
  server.registerTool(
    "memory",
    {
      title: "Memory",
      description: `Persistent cognitive graph. Pass library explicitly on store/query/connect for caller isolation; omission uses the configured default. switch-library is deprecated compatibility behavior that changes only the current process fallback.`,
      inputSchema: {
        operation: z.enum(["store", "query", "connect", "list-libraries", "switch-library"]),
        content: z.string().min(1).max(100_000).optional(),
        type: z.enum(["thought", "hypothesis", "evidence", "conclusion"]).optional(),
        tags: z.array(z.string().max(128)).max(50).optional(),
        sourceThought: z.number().int().min(1).optional(),
        query: z.string().min(1).max(10_000).optional(),
        limit: z.number().int().min(1).max(100).optional(),
        sourceId: z.string().min(1).optional(),
        targetId: z.string().min(1).optional(),
        relation: z.enum(["supports", "contradicts", "refines", "depends-on", "generalizes", "exemplifies"]).optional(),
        library: z.string().regex(SAFE_LOGICAL_NAME_PATTERN, "must be a safe logical name").optional(),
      },
    },
    async args => {
      try {
        if (!memory.isEnabled()) return toolError("Memory is disabled. Set memory.enabled=true in .deep-think.json to opt in.");

        switch (args.operation) {
          case "store": {
            if (!args.content) return toolError("content is required for store");
            const node = await memory.store(
              args.content,
              args.type ?? "thought",
              args.tags ?? [],
              args.sourceThought,
              args.library,
            );
            const stats = await memory.getStats(args.library);
            return toolSuccess({
              stored: { id: node.id, type: node.type, tags: node.tags },
              library: stats.library,
              revision: stats.revision,
              totalNodes: stats.nodeCount,
            });
          }

          case "query": {
            if (!args.query) return toolError("query text is required");
            const results = await memory.query(args.query, args.limit ?? 5, args.library);
            const stats = await memory.getStats(args.library);
            return toolSuccess({
              library: stats.library,
              revision: stats.revision,
              results: results.map(result => ({
                id: result.node.id,
                type: result.node.type,
                content: result.node.content,
                tags: result.node.tags,
                score: Math.round(result.score * 1000) / 1000,
                connections: result.node.connections.length,
                sourceThought: result.node.sourceThought ?? null,
              })),
              totalSearched: stats.nodeCount,
            });
          }

          case "connect": {
            if (!args.sourceId || !args.targetId || !args.relation) {
              return toolError("sourceId, targetId, and relation are required for connect");
            }
            const result = await memory.connect(args.sourceId, args.targetId, args.relation, args.library);
            if (!result.success) return toolError(result.error ?? "Unable to connect nodes");
            const connected = await memory.getConnected(args.sourceId, args.library);
            const stats = await memory.getStats(args.library);
            return toolSuccess({
              connected: true,
              library: stats.library,
              revision: stats.revision,
              sourceId: args.sourceId,
              targetId: args.targetId,
              relation: args.relation,
              sourceConnections: connected.map(connection => ({
                nodeId: connection.node.id,
                relation: connection.relation,
                direction: connection.direction,
                preview: connection.node.content.slice(0, 80),
              })),
            });
          }

          case "list-libraries": {
            const stats = await memory.getStats();
            return toolSuccess({
              defaultLibrary: memory.defaultLibrary(),
              libraries: memory.getLibraries(),
              defaultStats: stats,
            });
          }

          case "switch-library": {
            if (!args.library) return toolError("library name is required");
            const result = await memory.switchLibrary(args.library);
            return toolSuccess({
              ...result,
              switched: true,
              warning: "Deprecated: pass library explicitly on each memory operation.",
            });
          }
        }
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
    },
  );
}

function toolSuccess(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
