import { existsSync, lstatSync, readdirSync, statSync, unlinkSync } from "fs";
import { join, resolve } from "path";
import type { CheckpointData } from "../types.js";
import type { IPersistenceAdapter } from "./types.js";
import { parseCheckpointData } from "./data-schemas.js";
import {
  assertNoSymbolicLinks,
  assertSafeLogicalName,
  atomicWriteJson,
  readUtf8FileNoFollow,
} from "./safe-json-file.js";

const CHECKPOINT_PREFIX = "checkpoint-";

export class FileStore implements IPersistenceAdapter {
  private directory: string;
  private maxCheckpoints: number;

  constructor(directory: string, maxCheckpoints: number) {
    if (!Number.isInteger(maxCheckpoints) || maxCheckpoints < 1) {
      throw new Error(`Invalid maxCheckpoints '${maxCheckpoints}'. Expected an integer >= 1.`);
    }
    this.directory = resolve(directory);
    this.maxCheckpoints = maxCheckpoints;
  }

  private filePath(name: string): string {
    assertSafeLogicalName(name, "checkpoint");
    return join(this.directory, `${CHECKPOINT_PREFIX}${name}.json`);
  }

  private legacyFilePath(name: string): string {
    assertSafeLogicalName(name, "checkpoint");
    return join(this.directory, `${name}.json`);
  }

  async save(name: string, data: CheckpointData): Promise<void> {
    const path = this.filePath(name);
    if (data.name !== name) {
      throw new Error(`Checkpoint name mismatch: argument '${name}' does not match data '${data.name}'.`);
    }
    const validated = parseCheckpointData(data);
    atomicWriteJson(this.directory, path, validated);
    this.rotate();
  }

  async load(name: string): Promise<CheckpointData | null> {
    const primary = this.filePath(name);
    const legacy = this.legacyFilePath(name);
    const path = existsSync(primary) ? primary : legacy;
    const raw = readUtf8FileNoFollow(this.directory, path);
    if (raw === null) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Corrupt checkpoint '${name}': ${error instanceof Error ? error.message : String(error)}`);
    }
    const checkpoint = parseCheckpointData(parsed);
    if (checkpoint.name !== name) {
      throw new Error(`Checkpoint file/name mismatch for '${name}'.`);
    }
    return checkpoint;
  }

  async list(): Promise<CheckpointData[]> {
    if (!existsSync(this.directory)) return [];
    assertNoSymbolicLinks(this.directory);

    const files = readdirSync(this.directory)
      .filter(file => file.endsWith(".json"))
      .sort((a, b) => statSync(join(this.directory, b)).mtimeMs - statSync(join(this.directory, a)).mtimeMs);

    const checkpoints: CheckpointData[] = [];
    for (const file of files) {
      try {
        const path = join(this.directory, file);
        const raw = readUtf8FileNoFollow(this.directory, path);
        if (raw === null) continue;
        checkpoints.push(parseCheckpointData(JSON.parse(raw)));
      } catch (error) {
        console.error(`Warning: Ignoring invalid checkpoint file '${file}': ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return checkpoints;
  }

  async delete(name: string): Promise<boolean> {
    const primary = this.filePath(name);
    const legacy = this.legacyFilePath(name);
    const path = existsSync(primary) ? primary : legacy;
    if (!existsSync(path)) return false;

    // Validate both path safety and logical identity before deleting a legacy file.
    const raw = readUtf8FileNoFollow(this.directory, path);
    if (raw === null) return false;
    const checkpoint = parseCheckpointData(JSON.parse(raw));
    if (checkpoint.name !== name) {
      throw new Error(`Checkpoint file/name mismatch for '${name}'.`);
    }
    unlinkSync(path);
    return true;
  }

  private rotate(): void {
    if (!existsSync(this.directory)) return;
    assertNoSymbolicLinks(this.directory);

    const files = readdirSync(this.directory)
      .filter(file => file.startsWith(CHECKPOINT_PREFIX) && file.endsWith(".json"))
      .map(file => {
        const path = join(this.directory, file);
        assertNoSymbolicLinks(path);
        if (!lstatSync(path).isFile()) {
          throw new Error(`Checkpoint path is not a regular file: ${path}`);
        }
        return { name: file, mtime: statSync(path).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const file of files.slice(this.maxCheckpoints)) {
      unlinkSync(join(this.directory, file.name));
    }
  }
}
