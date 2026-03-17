import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CognitiveMemory } from "../engine/cognitive-memory.js";
import type { DeepThinkConfig } from "../types.js";

export function registerMemoryTool(server: McpServer, memory: CognitiveMemory, config: DeepThinkConfig): void {
  server.registerTool(
    "memory",
    {
      title: "Memory",
      description: `Cognitive knowledge graph for cross-session knowledge accumulation.

Operations:
- store: Save a knowledge node (thought, hypothesis, evidence, or conclusion). Include tags for better retrieval. Returns the node ID for later connections.
- query: Retrieve relevant nodes by TF-IDF similarity search. Use to recall prior knowledge before starting new reasoning.
- connect: Create a directed relationship between two nodes (supports, contradicts, refines, depends-on, generalizes, exemplifies).
- list-libraries: Show all available memory libraries.
- switch-library: Switch to a different library (e.g., per-project or per-topic).

When to use:
- After reaching a key conclusion worth remembering across sessions.
- Before deep-diving into a topic, query first to check what's already known.
- To build a knowledge graph by connecting related insights.`,
      inputSchema: {
        operation: z.enum(["store", "query", "connect", "list-libraries", "switch-library"])
          .describe("Operation to perform"),
        // store params
        content: z.string().optional()
          .describe("Content to store or query text"),
        type: z.enum(["thought", "hypothesis", "evidence", "conclusion"]).optional()
          .describe("[store] Node type"),
        tags: z.array(z.string()).optional()
          .describe("[store] Tags for categorization and retrieval"),
        sourceThought: z.number().optional()
          .describe("[store] Link to the think step that produced this knowledge"),
        // query params
        query: z.string().optional()
          .describe("[query] Search text"),
        limit: z.number().optional()
          .describe("[query] Max results (default: 5)"),
        // connect params
        sourceId: z.string().optional()
          .describe("[connect] Source node ID"),
        targetId: z.string().optional()
          .describe("[connect] Target node ID"),
        relation: z.enum(["supports", "contradicts", "refines", "depends-on", "generalizes", "exemplifies"]).optional()
          .describe("[connect] Relationship type"),
        // switch-library params
        library: z.string().optional()
          .describe("[switch-library] Library name to switch to"),
      },
    },
    async (args) => {
      if (!memory.isEnabled()) {
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "Memory is disabled in config. Set memory.enabled=true in .deep-think.json" }) }] };
      }

      switch (args.operation) {
        case "store": {
          if (!args.content) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "content is required for store" }) }] };
          }
          const node = memory.store(
            args.content,
            args.type ?? "thought",
            args.tags ?? [],
            args.sourceThought,
          );
          const stats = memory.getStats();
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                stored: { id: node.id, type: node.type, tags: node.tags },
                library: stats.library,
                totalNodes: stats.nodeCount,
              }, null, 2),
            }],
          };
        }

        case "query": {
          if (!args.query) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "query text is required" }) }] };
          }
          const results = memory.query(args.query, args.limit ?? 5);
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                results: results.map(r => ({
                  id: r.node.id,
                  type: r.node.type,
                  content: r.node.content,
                  tags: r.node.tags,
                  score: Math.round(r.score * 1000) / 1000,
                  connections: r.node.connections.length,
                  sourceThought: r.node.sourceThought ?? null,
                })),
                totalSearched: memory.getStats().nodeCount,
              }, null, 2),
            }],
          };
        }

        case "connect": {
          if (!args.sourceId || !args.targetId || !args.relation) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "sourceId, targetId, and relation are required for connect" }) }] };
          }
          const result = memory.connect(args.sourceId, args.targetId, args.relation);
          if (!result.success) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: result.error }) }] };
          }
          // Return connected graph around source
          const connected = memory.getConnected(args.sourceId);
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                connected: true,
                sourceId: args.sourceId,
                targetId: args.targetId,
                relation: args.relation,
                sourceConnections: connected.map(c => ({
                  nodeId: c.node.id,
                  relation: c.relation,
                  direction: c.direction,
                  preview: c.node.content.slice(0, 80),
                })),
              }, null, 2),
            }],
          };
        }

        case "list-libraries": {
          const libraries = memory.getLibraries();
          const stats = memory.getStats();
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                activeLibrary: stats.library,
                libraries,
                activeStats: stats,
              }, null, 2),
            }],
          };
        }

        case "switch-library": {
          if (!args.library) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "library name is required" }) }] };
          }
          const result = memory.switchLibrary(args.library);
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                switched: true,
                previous: result.previous,
                current: result.current,
                nodeCount: result.nodeCount,
              }, null, 2),
            }],
          };
        }
      }
    },
  );
}
