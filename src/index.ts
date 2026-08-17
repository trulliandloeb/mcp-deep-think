#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ThoughtStore } from "./engine/thought-store.js";
import { registerThinkTool } from "./tools/think.js";
import { registerBranchTool } from "./tools/branch.js";
import { registerCheckpointTool } from "./tools/checkpoint.js";
import { registerReflectTool } from "./tools/reflect.js";
import { registerStrategizeTool } from "./tools/strategize.js";
import { registerMemoryTool } from "./tools/memory.js";
import { CognitiveMemory } from "./engine/cognitive-memory.js";
import { loadConfig } from "./config/loader.js";
import { CheckpointService } from "./persistence/checkpoint-service.js";
import { VERSION } from "./version.js";
import { SessionManager } from "./engine/session-manager.js";
import { registerSessionTool } from "./tools/session.js";
import { SessionCheckpointService } from "./persistence/session-checkpoint-service.js";

const server = new McpServer({
  name: "mcp-deep-think",
  version: VERSION,
});

const config = loadConfig();
const store = new ThoughtStore(config);
const memory = new CognitiveMemory(config);
const checkpoints = new CheckpointService(store, config);
const sessions = new SessionManager(config);
const sessionCheckpoints = new SessionCheckpointService(config, sessions);

registerSessionTool(server, sessions);
registerThinkTool(server, store, config, memory, checkpoints, sessions, sessionCheckpoints);
registerBranchTool(server, store, config, sessions);
registerCheckpointTool(server, checkpoints, sessionCheckpoints, sessions);
registerReflectTool(server, store, config, sessions);
registerStrategizeTool(server, store, config, sessions);
registerMemoryTool(server, memory, config);

async function runServer() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("mcp-deep-think server running on stdio");
}

runServer().catch((error) => {
  console.error("Fatal error running server:", error);
  process.exit(1);
});
