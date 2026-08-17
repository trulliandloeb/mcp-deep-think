import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [rawCommand, ...rawArgs] = process.argv.slice(2);
if (!rawCommand) throw new Error("Usage: node scripts/smoke-memory-concurrency.mjs <command> [args...]");
const command = rawCommand.startsWith("./") || rawCommand.startsWith("mcp-deep-think")
  ? join(root, rawCommand.replace(/^\.\//, ""))
  : rawCommand;
const args = rawArgs.map(arg => isAbsolute(arg)
  ? arg
  : (arg.startsWith("dist/") || arg.startsWith("./") ? join(root, arg.replace(/^\.\//, "")) : arg));
const cwd = await mkdtemp(join(tmpdir(), "mcp-dt-memory-concurrency-"));
await writeFile(join(cwd, ".deep-think.json"), JSON.stringify({
  memory: {
    enabled: true,
    directory: "state/memory",
    maxNodes: 100,
    autoStore: false,
    autoRecall: false,
  },
  persistence: {
    directory: "state/checkpoints",
    stateDirectory: "state/sessions",
    autoSave: false,
  },
}, null, 2));

async function call(name, arguments_) {
  const transport = new StdioClientTransport({ command, args, cwd, stderr: "pipe" });
  const client = new Client({ name: "memory-concurrency-smoke", version: "1" });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name, arguments: arguments_ });
    const text = result.content.find(item => item.type === "text")?.text ?? "";
    if (result.isError) throw new Error(`${name}: ${text}`);
    return JSON.parse(text);
  } finally {
    await client.close().catch(() => undefined);
  }
}

try {
  await Promise.all([
    call("memory", { operation: "store", library: "shared", content: "writer alpha", type: "thought" }),
    call("memory", { operation: "store", library: "shared", content: "writer beta", type: "thought" }),
  ]);
  const shared = await call("memory", { operation: "query", library: "shared", query: "writer", limit: 10 });
  if (shared.totalSearched !== 2 || shared.revision !== 2 || shared.results.length !== 2) {
    throw new Error(`Lost concurrent update: ${JSON.stringify(shared)}`);
  }

  await call("memory", { operation: "store", library: "alpha", content: "alpha-only", type: "thought" });
  await call("memory", { operation: "store", library: "beta", content: "beta-only", type: "thought" });
  const alpha = await call("memory", { operation: "query", library: "alpha", query: "alpha-only" });
  const beta = await call("memory", { operation: "query", library: "beta", query: "alpha-only" });
  if (alpha.results.length !== 1 || beta.results.length !== 0) {
    throw new Error(`Explicit library isolation failed: ${JSON.stringify({ alpha, beta })}`);
  }
  console.log(JSON.stringify({ ok: true, sharedNodes: 2, sharedRevision: 2, isolatedLibraries: true }, null, 2));
} finally {
  await rm(cwd, { recursive: true, force: true });
}
