import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CheckpointService } from "../persistence/checkpoint-service.js";

export function registerCheckpointTool(server: McpServer, checkpoints: CheckpointService): void {
  server.registerTool(
    "checkpoint",
    {
      title: "Checkpoint",
      description: `Save and restore reasoning state, including stage flow progress. Enables persistent thinking across sessions.

Use checkpoints to:
- Save progress before exploring a risky reasoning path
- Resume a thought chain after a session restart (stage flow position is preserved)
- Create snapshots at key decision points
- Roll back to a previous state if reasoning goes off track

What gets saved: thought chain, branches, active strategy, stage flow state (current stage + history).

Operations:
- save: Snapshot the current state
- load: Restore a previously saved checkpoint (resumes stage flow where you left off)
- list: Show all available checkpoints
- delete: Remove a checkpoint`,
      inputSchema: {
        operation: z.enum(["save", "load", "list", "delete"]).describe("Checkpoint operation"),
        name: z.string().optional().describe("Checkpoint name (for save/load/delete)"),
      },
    },
    async args => {
      switch (args.operation) {
        case "save": {
          try {
            const saved = await checkpoints.save(args.name);
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ saved: saved.name, thoughtCount: saved.thoughtCount }, null, 2) }],
            };
          } catch (error) {
            return toolError(error);
          }
        }

        case "load": {
          if (!args.name) return toolError("load requires a checkpoint name");
          try {
            const loaded = await checkpoints.load(args.name);
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ loaded: loaded.name, thoughtCount: loaded.thoughtCount }, null, 2) }],
            };
          } catch (error) {
            return toolError(error);
          }
        }

        case "list": {
          try {
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ checkpoints: await checkpoints.list() }, null, 2) }],
            };
          } catch (error) {
            return toolError(error);
          }
        }

        case "delete": {
          if (!args.name) return toolError("delete requires a checkpoint name");
          try {
            const deleted = await checkpoints.delete(args.name);
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ deleted: args.name, success: deleted }, null, 2) }],
            };
          } catch (error) {
            return toolError(error);
          }
        }
      }
    },
  );
}

function toolError(error: unknown) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: error instanceof Error ? error.message : String(error),
    }],
  };
}
