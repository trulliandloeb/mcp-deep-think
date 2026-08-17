import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
await rm(join(root, "dist"), { recursive: true, force: true });
await rm(join(root, "node_modules"), { recursive: true, force: true });
for (const entry of await readdir(root)) {
  if (entry === "mcp-deep-think" || entry.startsWith("mcp-deep-think-")) {
    await rm(join(root, entry), { recursive: true, force: true });
  }
}
