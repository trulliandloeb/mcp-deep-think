import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CheckpointService } from "../persistence/checkpoint-service.js";
import type { SessionCheckpointService } from "../persistence/session-checkpoint-service.js";
import type { SessionManager } from "../engine/session-manager.js";

export function registerCheckpointTool(
  server: McpServer,
  legacy: CheckpointService,
  sessionCheckpoints: SessionCheckpointService,
  sessions: SessionManager,
): void {
  server.registerTool(
    "checkpoint",
    {
      title: "Checkpoint",
      description: `Save/list/restore/delete checkpoints scoped to sessionId. Use fork to create a new session from a checkpoint and import-legacy to explicitly migrate a v0.5 global checkpoint. Omitting sessionId uses deprecated global legacy checkpoints.`,
      inputSchema: {
        operation: z.enum(["save", "load", "list", "delete", "fork", "import-legacy"]),
        sessionId: z.string().uuid().optional(),
        expectedRevision: z.number().int().min(0).optional(),
        name: z.string().optional(),
        newSessionName: z.string().trim().min(1).max(128).optional(),
      },
    },
    async args => {
      try {
        if (args.sessionId) {
          switch (args.operation) {
            case "save": {
              const saved = await sessionCheckpoints.save(args.sessionId, args.name, args.expectedRevision);
              return success({
                saved: saved.name,
                thoughtCount: saved.thoughtCount,
                sessionId: args.sessionId,
                revision: saved.revision,
              });
            }
            case "load": {
              if (!args.name) return error("load requires a checkpoint name");
              const record = await sessionCheckpoints.restore(args.sessionId, args.name, args.expectedRevision);
              return success({
                loaded: args.name,
                thoughtCount: record.thoughtHistory.length,
                sessionId: record.sessionId,
                revision: record.revision,
              });
            }
            case "list": {
              const record = await sessions.readRecord(args.sessionId);
              return success({
                checkpoints: await sessionCheckpoints.list(args.sessionId),
                sessionId: record.sessionId,
                revision: record.revision,
              });
            }
            case "delete": {
              if (!args.name) return error("delete requires a checkpoint name");
              const record = await sessions.readRecord(args.sessionId);
              return success({
                deleted: args.name,
                success: await sessionCheckpoints.delete(args.sessionId, args.name),
                sessionId: record.sessionId,
                revision: record.revision,
              });
            }
            case "fork": {
              if (!args.name) return error("fork requires a checkpoint name");
              const fork = await sessionCheckpoints.fork(args.sessionId, args.name, args.newSessionName);
              return success(sessions.summary(fork));
            }
            case "import-legacy": {
              if (!args.name) return error("import-legacy requires a checkpoint name");
              const record = await sessionCheckpoints.importLegacy(args.sessionId, args.name, args.expectedRevision);
              return success({
                imported: args.name,
                thoughtCount: record.thoughtHistory.length,
                sessionId: record.sessionId,
                revision: record.revision,
              });
            }
          }
        }

        if (args.operation === "fork" || args.operation === "import-legacy") {
          return error(`${args.operation} requires sessionId`);
        }
        switch (args.operation) {
          case "save": {
            const saved = await legacy.save(args.name);
            return success({
              saved: saved.name,
              thoughtCount: saved.thoughtCount,
              sessionId: null,
              revision: null,
              warning: legacyWarning(),
            });
          }
          case "load": {
            if (!args.name) return error("load requires a checkpoint name");
            const loaded = await legacy.load(args.name);
            return success({
              loaded: loaded.name,
              thoughtCount: loaded.thoughtCount,
              sessionId: null,
              revision: null,
              warning: legacyWarning(),
            });
          }
          case "list":
            return success({ checkpoints: await legacy.list(), sessionId: null, revision: null, warning: legacyWarning() });
          case "delete": {
            if (!args.name) return error("delete requires a checkpoint name");
            return success({
              deleted: args.name,
              success: await legacy.delete(args.name),
              sessionId: null,
              revision: null,
              warning: legacyWarning(),
            });
          }
        }
      } catch (caught) {
        return error(caught instanceof Error ? caught.message : String(caught));
      }
    },
  );
}

function legacyWarning(): string {
  return "Deprecated global checkpoint namespace: pass sessionId for isolation.";
}

function success(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function error(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
