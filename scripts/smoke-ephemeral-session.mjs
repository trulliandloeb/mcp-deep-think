import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [rawCommand, ...rawArgs] = process.argv.slice(2);
if (!rawCommand) throw new Error("Usage: node scripts/smoke-ephemeral-session.mjs <command> [args...]");
const command = rawCommand.startsWith("./") || rawCommand.startsWith("mcp-deep-think")
  ? join(root, rawCommand.replace(/^\.\//, ""))
  : rawCommand;
const args = rawArgs.map(arg => {
  if (isAbsolute(arg)) return arg;
  return arg.startsWith("dist/") || arg.startsWith("./")
    ? join(root, arg.replace(/^\.\//, ""))
    : arg;
});
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf-8"));
const cwd = await mkdtemp(join(tmpdir(), "mcp-dt-ephemeral-session-"));

async function call(name, arguments_) {
  const transport = new StdioClientTransport({ command, args, cwd, stderr: "pipe" });
  const client = new Client({ name: "ephemeral-session-smoke", version: "1" });
  try {
    await client.connect(transport);
    if (client.getServerVersion()?.version !== packageJson.version) {
      throw new Error(`Unexpected version: ${JSON.stringify(client.getServerVersion())}`);
    }
    const result = await client.callTool({ name, arguments: arguments_ });
    const text = result.content.find(item => item.type === "text")?.text ?? "";
    if (result.isError) throw new Error(`${name}: ${text}`);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } finally {
    await client.close().catch(() => undefined);
  }
}

try {
  const created = await call("session", { operation: "create", name: "ephemeral-smoke" });
  const sessionId = created.sessionId;
  const first = await call("think", {
    sessionId,
    expectedRevision: 0,
    thought: "first ephemeral thought",
    thoughtNumber: 1,
    totalThoughts: 2,
    nextThoughtNeeded: true,
  });
  const second = await call("think", {
    sessionId,
    expectedRevision: 1,
    thought: "second ephemeral thought",
    thoughtNumber: 2,
    totalThoughts: 2,
    nextThoughtNeeded: false,
  });
  const reflected = await call("reflect", { sessionId, focus: "progress", format: "json" });
  if (first.thoughtHistoryLength !== 1 || second.thoughtHistoryLength !== 2 || reflected.progress.totalThoughts !== 2) {
    throw new Error(`Session continuity failed: ${JSON.stringify({ first, second, reflected })}`);
  }
  console.log(JSON.stringify({ ok: true, sessionId, revision: second.revision, thoughtCount: 2 }, null, 2));
} finally {
  await rm(cwd, { recursive: true, force: true });
}
