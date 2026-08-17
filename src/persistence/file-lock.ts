import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { assertNoSymbolicLinks, ensurePrivateDirectory, readUtf8FileNoFollow } from "./safe-json-file.js";

export class FileLockTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms waiting for lock: ${label}`);
    this.name = "FileLockTimeoutError";
  }
}

export interface FileLockOptions {
  baseDirectory: string;
  lockPath: string;
  label: string;
  timeoutMs: number;
  staleLockMs: number;
}

export async function acquireFileLock(options: FileLockOptions): Promise<() => void> {
  ensurePrivateDirectory(options.baseDirectory);
  const deadline = Date.now() + options.timeoutMs;
  while (true) {
    assertNoSymbolicLinks(options.lockPath);
    try {
      const fd = openSync(options.lockPath, "wx", 0o600);
      try {
        writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`, "utf-8");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      return () => releaseFileLock(options.lockPath);
    } catch (error) {
      if (!isAlreadyExists(error)) throw error;
      if (recoverStaleLock(options)) continue;
      if (Date.now() >= deadline) throw new FileLockTimeoutError(options.label, options.timeoutMs);
      await delay(Math.min(25, Math.max(1, deadline - Date.now())));
    }
  }
}

function recoverStaleLock(options: FileLockOptions): boolean {
  if (!existsSync(options.lockPath)) return true;
  assertNoSymbolicLinks(options.lockPath);
  let age: number;
  try {
    age = Date.now() - statSync(options.lockPath).mtimeMs;
  } catch (error) {
    if (isNotFound(error)) return true;
    throw error;
  }
  if (age < options.staleLockMs) return false;

  let ownerPid: number | undefined;
  try {
    const owner = JSON.parse(readUtf8FileNoFollow(options.baseDirectory, options.lockPath) ?? "null");
    if (Number.isInteger(owner?.pid)) ownerPid = owner.pid;
  } catch {
    // A stale malformed lock has no trustworthy owner.
  }
  if (ownerPid !== undefined && processIsAlive(ownerPid)) return false;
  try {
    unlinkSync(options.lockPath);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  return true;
}

function releaseFileLock(path: string): void {
  if (!existsSync(path)) return;
  assertNoSymbolicLinks(path);
  unlinkSync(path);
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolveDelay => setTimeout(resolveDelay, milliseconds));
}
