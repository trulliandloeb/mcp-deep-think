import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ThoughtStore } from "../../src/engine/thought-store.js";
import { CognitiveMemory } from "../../src/engine/cognitive-memory.js";
import { CheckpointService } from "../../src/persistence/checkpoint-service.js";
import { registerThinkTool } from "../../src/tools/think.js";
import { registerBranchTool } from "../../src/tools/branch.js";
import { registerCheckpointTool } from "../../src/tools/checkpoint.js";
import { registerReflectTool } from "../../src/tools/reflect.js";
import { registerStrategizeTool } from "../../src/tools/strategize.js";
import { registerMemoryTool } from "../../src/tools/memory.js";
import { SessionManager } from "../../src/engine/session-manager.js";
import { registerSessionTool } from "../../src/tools/session.js";
import { SessionCheckpointService } from "../../src/persistence/session-checkpoint-service.js";
import type { DeepThinkConfig } from "../../src/types.js";

export async function createTestMcp(config: DeepThinkConfig) {
  const server = new McpServer({ name: "test-deep-think", version: "test" });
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

  const client = new Client({ name: "test-client", version: "test" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    store,
    sessions,
    async call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const textBlock = result.content.find(block => block.type === "text");
      const text = textBlock?.type === "text" ? textBlock.text : "";
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // Error tools may intentionally return plain text.
      }
      return { ...result, text, data };
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
