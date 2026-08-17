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

const server = new McpServer({
  name: "mcp-deep-think",
  version: VERSION,
});

const config = loadConfig();
const store = new ThoughtStore(config);
const memory = new CognitiveMemory(config);
const checkpoints = new CheckpointService(store, config);

registerThinkTool(server, store, config, memory, checkpoints);
registerBranchTool(server, store, config);
registerCheckpointTool(server, checkpoints);
registerReflectTool(server, store, config);
registerStrategizeTool(server, store, config);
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
