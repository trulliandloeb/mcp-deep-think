import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [rawCommand, ...rawArgs] = process.argv.slice(2);
if (!rawCommand) throw new Error("Usage: node scripts/smoke-mcp.mjs <command> [args...]");
const command = rawCommand.startsWith("./") || rawCommand.startsWith("mcp-deep-think")
  ? join(root, rawCommand.replace(/^\.\//, ""))
  : rawCommand;
const args = rawArgs.map(arg => {
  if (isAbsolute(arg)) return arg;
  const candidate = join(root, arg);
  return arg.startsWith("dist/") || arg.startsWith("./") || arg.startsWith("mcp-deep-think")
    ? candidate
    : arg;
});
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf-8"));
const cwd = await mkdtemp(join(tmpdir(), "mcp-deep-think-smoke-"));
const transport = new StdioClientTransport({ command, args, cwd, stderr: "pipe" });
const client = new Client({ name: "mcp-deep-think-smoke", version: "1" });

try {
  await client.connect(transport);
  const version = client.getServerVersion();
  if (version?.name !== "mcp-deep-think" || version.version !== packageJson.version) {
    throw new Error(`Unexpected server version: ${JSON.stringify(version)}`);
  }

  const tools = await client.listTools();
  const names = tools.tools.map(tool => tool.name).sort();
  const expected = ["branch", "checkpoint", "memory", "reflect", "session", "strategize", "think"];
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error(`Unexpected tools: ${JSON.stringify(names)}`);
  }

  const created = await client.callTool({ name: "session", arguments: { operation: "create", name: "smoke" } });
  if (created.isError) throw new Error(`Session smoke failed: ${JSON.stringify(created.content)}`);
  const createdText = created.content.find(item => item.type === "text")?.text ?? "{}";
  const session = JSON.parse(createdText);
  const result = await client.callTool({
    name: "think",
    arguments: {
      sessionId: session.sessionId,
      expectedRevision: 0,
      thought: "smoke test",
      thoughtNumber: 1,
      totalThoughts: 1,
      nextThoughtNeeded: false,
      reasoningQuality: "high",
    },
  });
  if (result.isError) throw new Error(`Think smoke failed: ${JSON.stringify(result.content)}`);
  console.log(JSON.stringify({ ok: true, version, tools: names, sessionId: session.sessionId }, null, 2));
} finally {
  await client.close().catch(() => undefined);
  await rm(cwd, { recursive: true, force: true });
}
