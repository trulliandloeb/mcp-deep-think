import { copyFile, mkdir } from "node:fs/promises";

await mkdir(new URL("../dist/engine/", import.meta.url), { recursive: true });
await copyFile(
  new URL("../src/engine/strategy-stages.json", import.meta.url),
  new URL("../dist/engine/strategy-stages.json", import.meta.url),
);
