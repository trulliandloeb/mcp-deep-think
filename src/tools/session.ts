import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SessionManager } from "../engine/session-manager.js";

export function registerSessionTool(server: McpServer, sessions: SessionManager): void {
  server.registerTool(
    "session",
    {
      title: "Session",
      description: `Create and manage isolated, file-backed reasoning sessions.

Operations:
- create: Create a new session and return sessionId/revision.
- get: Read one session summary.
- list: List sessions, optionally filtered by projectNamespace.
- reset: Clear one session with optional expectedRevision conflict protection.
- fork: Copy one session into a new isolated sessionId.
- delete: Delete one session with optional expectedRevision protection.`,
      inputSchema: {
        operation: z.enum(["create", "get", "list", "reset", "fork", "delete"]),
        sessionId: z.string().uuid().optional(),
        expectedRevision: z.number().int().min(0).optional(),
        name: z.string().trim().min(1).max(128).optional(),
        projectNamespace: z.string().trim().min(1).max(128).optional(),
      },
    },
    async args => {
      try {
        switch (args.operation) {
          case "create": {
            const record = await sessions.create({ name: args.name, projectNamespace: args.projectNamespace });
            return success(sessions.summary(record));
          }
          case "get": {
            if (!args.sessionId) return error("get requires sessionId");
            return success(sessions.summary(await sessions.readRecord(args.sessionId)));
          }
          case "list":
            return success({ sessions: await sessions.list(args.projectNamespace) });
          case "reset": {
            if (!args.sessionId) return error("reset requires sessionId");
            return success(sessions.summary(await sessions.reset(args.sessionId, args.expectedRevision)));
          }
          case "fork": {
            if (!args.sessionId) return error("fork requires sessionId");
            const record = await sessions.fork(args.sessionId, {
              name: args.name,
              projectNamespace: args.projectNamespace,
            });
            return success(sessions.summary(record));
          }
          case "delete": {
            if (!args.sessionId) return error("delete requires sessionId");
            const deleted = await sessions.delete(args.sessionId, args.expectedRevision);
            return success({ deleted: args.sessionId, success: deleted });
          }
        }
      } catch (caught) {
        return error(caught instanceof Error ? caught.message : String(caught));
      }
    },
  );
}

function success(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function error(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
