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

const server = new McpServer({
  name: "mcp-deep-think",
  version: "0.3.0",
});

const config = loadConfig();
const store = new ThoughtStore(config);
const memory = new CognitiveMemory(config);

registerThinkTool(server, store, config, memory);
registerBranchTool(server, store, config);
registerCheckpointTool(server, store, config);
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
