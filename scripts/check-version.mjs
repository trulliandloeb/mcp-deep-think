import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf-8"));
const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf-8"));
const versionSource = await readFile(join(root, "src", "version.ts"), "utf-8");
const sourceVersion = versionSource.match(/VERSION\s*=\s*"([^"]+)"/)?.[1];
const versions = {
  package: packageJson.version,
  lock: lock.packages?.[""]?.version,
  source: sourceVersion,
};
if (new Set(Object.values(versions)).size !== 1) {
  throw new Error(`Version mismatch: ${JSON.stringify(versions)}`);
}
const tag = process.env.GITHUB_REF_NAME;
if (tag?.startsWith("v") && tag !== `v${packageJson.version}`) {
  throw new Error(`Tag ${tag} does not match package version ${packageJson.version}`);
}
console.log(JSON.stringify({ ok: true, version: packageJson.version, tag: tag ?? null }));
