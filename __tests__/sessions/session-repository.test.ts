import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { randomUUID } from "crypto";
import { SessionRepository, RevisionConflictError } from "../../src/persistence/session-repository.js";
import { DEFAULT_CONFIG } from "../../src/config/schema.js";
import type { DeepThinkConfig, StoredThought } from "../../src/types.js";

function config(directory: string): DeepThinkConfig {
  const value = structuredClone(DEFAULT_CONFIG);
  Object.assign(value.persistence, {
    stateDirectory: join(directory, "state"),
    lockTimeoutMs: 1000,
    staleLockMs: 5000,
  });
  return value;
}

function stored(number: number, sessionId: string): StoredThought {
  return {
    thought: `thought ${number}`,
    thoughtNumber: number,
    totalThoughts: number,
    nextThoughtNeeded: false,
    timestamp: new Date().toISOString(),
    sessionId,
  };
}

describe("SessionRepository", () => {
  let directory: string;

  beforeEach(() => {
    directory = join(tmpdir(), `mcp-dt-session-repo-${randomUUID()}`);
    mkdirSync(directory, { recursive: true });
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it("creates, persists, reads, and lists isolated sessions", async () => {
    const repository = new SessionRepository(config(directory));
    const first = await repository.create({ name: "first", projectNamespace: "project-a" });
    const second = await repository.create({ name: "second", projectNamespace: "project-b" });

    expect(first.sessionId).not.toBe(second.sessionId);
    expect(first.revision).toBe(0);
    expect((await repository.read(first.sessionId)).name).toBe("first");
    expect((await repository.list()).map(item => item.sessionId).sort()).toEqual(
      [first.sessionId, second.sessionId].sort(),
    );
  });

  it("commits one mutation with a new revision and rejects a stale revision", async () => {
    const repository = new SessionRepository(config(directory));
    const session = await repository.create({ name: "revision" });
    const updated = await repository.mutate(session.sessionId, 0, record => {
      record.thoughtHistory.push(stored(1, record.sessionId));
    });

    expect(updated.revision).toBe(1);
    expect(updated.thoughtHistory).toHaveLength(1);
    await expect(repository.mutate(session.sessionId, 0, () => undefined)).rejects.toBeInstanceOf(RevisionConflictError);
    expect((await repository.read(session.sessionId)).thoughtHistory).toHaveLength(1);
  });

  it("serializes concurrent same-revision writes without silent loss", async () => {
    const repository = new SessionRepository(config(directory));
    const session = await repository.create({ name: "concurrent" });
    const results = await Promise.allSettled([
      repository.mutate(session.sessionId, 0, record => {
        record.thoughtHistory.push(stored(1, record.sessionId));
      }),
      repository.mutate(session.sessionId, 0, record => {
        record.thoughtHistory.push(stored(2, record.sessionId));
      }),
    ]);

    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect((await repository.read(session.sessionId)).thoughtHistory).toHaveLength(1);
  });

  it("resets, forks, and deletes without changing the source session identity", async () => {
    const repository = new SessionRepository(config(directory));
    const source = await repository.create({ name: "source" });
    await repository.mutate(source.sessionId, 0, record => {
      record.thoughtHistory.push(stored(1, record.sessionId));
    });

    const fork = await repository.fork(source.sessionId, { name: "fork" });
    expect(fork.sessionId).not.toBe(source.sessionId);
    expect(fork.thoughtHistory).toHaveLength(1);
    expect(fork.thoughtHistory[0]?.sessionId).toBe(fork.sessionId);

    const reset = await repository.reset(source.sessionId, 1);
    expect(reset.sessionId).toBe(source.sessionId);
    expect(reset.revision).toBe(2);
    expect(reset.thoughtHistory).toEqual([]);

    expect(await repository.delete(fork.sessionId, 0)).toBe(true);
    await expect(repository.read(fork.sessionId)).rejects.toThrow(/not found/i);
  });
});
