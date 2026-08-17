import { chmod, readFile, writeFile } from "node:fs/promises";

const path = new URL("../dist/mcp-deep-think.js", import.meta.url);
const source = await readFile(path, "utf-8");
const updated = source.replace(/^#!\/usr\/bin\/env node/, "#!/usr/bin/env bun");
await writeFile(path, updated, "utf-8");
if (process.platform !== "win32") await chmod(path, 0o755);
