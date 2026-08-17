import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import {
  SessionLockTimeoutError,
  SessionRepository,
} from "../../src/persistence/session-repository.js";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig } from "../../src/types.js";

function config(directory: string, lockTimeoutMs = 100, staleLockMs = 1000): DeepThinkConfig {
  const value = structuredClone(DEFAULT_CONFIG);
  value.persistence.stateDirectory = join(directory, "state");
  value.persistence.lockTimeoutMs = lockTimeoutMs;
  value.persistence.staleLockMs = staleLockMs;
  return value;
}

describe("SessionRepository security and recovery", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-session-security-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("fails closed on corrupt session data without rewriting it", async () => {
    const repository = new SessionRepository(config(directory));
    const session = await repository.create();
    const path = join(directory, "state", `session-${session.sessionId}.json`);
    writeFileSync(path, "{broken", "utf-8");

    await expect(repository.read(session.sessionId)).rejects.toThrow(/corrupt session/i);
    expect(readFileSync(path, "utf-8")).toBe("{broken");
  });

  it.runIf(process.platform !== "win32")("refuses a symlinked session file", async () => {
    const repository = new SessionRepository(config(directory));
    const session = await repository.create();
    const path = join(directory, "state", `session-${session.sessionId}.json`);
    const victim = join(directory, "victim.json");
    const original = readFileSync(path, "utf-8");
    writeFileSync(victim, original, "utf-8");
    unlinkSync(path);
    symlinkSync(victim, path);

    await expect(repository.read(session.sessionId)).rejects.toThrow(/symbolic link/i);
    await expect(repository.mutate(session.sessionId, 0, () => undefined)).rejects.toThrow(/symbolic link/i);
    expect(readFileSync(victim, "utf-8")).toBe(original);
  });

  it.runIf(process.platform !== "win32")("creates private state directories and files", async () => {
    const repository = new SessionRepository(config(directory));
    const session = await repository.create();
    const stateDirectory = join(directory, "state");
    const path = join(stateDirectory, `session-${session.sessionId}.json`);

    expect(statSync(stateDirectory).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("times out with diagnostics while a live owner holds the lock", async () => {
    const repository = new SessionRepository(config(directory, 50, 1000));
    const session = await repository.create();
    const lock = join(directory, "state", `session-${session.sessionId}.lock`);
    writeFileSync(lock, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));

    await expect(repository.mutate(session.sessionId, 0, () => undefined)).rejects.toBeInstanceOf(SessionLockTimeoutError);
  });

  it("recovers a stale lock whose owner is dead", async () => {
    const repository = new SessionRepository(config(directory, 500, 1000));
    const session = await repository.create();
    const lock = join(directory, "state", `session-${session.sessionId}.lock`);
    writeFileSync(lock, JSON.stringify({ pid: 99_999_999, createdAt: "old" }));
    const old = new Date(Date.now() - 5000);
    utimesSync(lock, old, old);

    const updated = await repository.mutate(session.sessionId, 0, () => undefined);
    expect(updated.revision).toBe(1);
  });

  it.runIf(process.platform !== "win32")("refuses a symlinked state directory", async () => {
    const real = join(directory, "real-state");
    const linked = join(directory, "linked-state");
    mkdirSync(real);
    chmodSync(real, 0o700);
    symlinkSync(real, linked);
    const value = config(directory);
    value.persistence.stateDirectory = linked;
    const repository = new SessionRepository(value);

    await expect(repository.create()).rejects.toThrow(/symbolic link/i);
  });
});
