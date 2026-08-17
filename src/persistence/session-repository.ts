import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { join, resolve } from "path";
import { randomUUID } from "crypto";
import type { DeepThinkConfig, SessionRecord, SessionSummary } from "../types.js";
import { parseSessionRecord } from "./data-schemas.js";
import {
  assertNoSymbolicLinks,
  atomicWriteJson,
  ensurePrivateDirectory,
  readUtf8FileNoFollow,
} from "./safe-json-file.js";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CreateSessionOptions {
  name?: string;
  projectNamespace?: string;
}

export class RevisionConflictError extends Error {
  constructor(sessionId: string, expected: number, actual: number) {
    super(`Revision conflict for session ${sessionId}: expected ${expected}, actual ${actual}`);
    this.name = "RevisionConflictError";
  }
}

export class SessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`Session not found: ${sessionId}`);
    this.name = "SessionNotFoundError";
  }
}

export class SessionLockTimeoutError extends Error {
  constructor(sessionId: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms waiting for session lock: ${sessionId}`);
    this.name = "SessionLockTimeoutError";
  }
}

export class SessionRepository {
  private readonly directory: string;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;

  constructor(config: DeepThinkConfig) {
    this.directory = resolve(config.persistence.stateDirectory);
    this.lockTimeoutMs = config.persistence.lockTimeoutMs;
    this.staleLockMs = config.persistence.staleLockMs;
  }

  async create(options: CreateSessionOptions = {}): Promise<SessionRecord> {
    ensurePrivateDirectory(this.directory);
    const now = new Date().toISOString();
    for (let attempt = 0; attempt < 5; attempt++) {
      const sessionId = randomUUID();
      const path = this.sessionPath(sessionId);
      if (existsSync(path)) continue;
      const record: SessionRecord = {
        schemaVersion: 1,
        sessionId,
        name: normalizeMetadata(options.name, "name"),
        projectNamespace: normalizeMetadata(options.projectNamespace, "projectNamespace"),
        revision: 0,
        createdAt: now,
        updatedAt: now,
        thoughtHistory: [],
        branches: {},
        activeStrategy: null,
        stageState: { currentStage: null, stageHistory: [] },
      };
      atomicWriteJson(this.directory, path, record);
      return record;
    }
    throw new Error("Unable to allocate a unique session ID");
  }

  async read(sessionId: string): Promise<SessionRecord> {
    return this.readRecord(sessionId);
  }

  async list(projectNamespace?: string): Promise<SessionSummary[]> {
    if (!existsSync(this.directory)) return [];
    assertNoSymbolicLinks(this.directory);
    const summaries: SessionSummary[] = [];
    for (const file of readdirSync(this.directory)) {
      if (!file.startsWith("session-") || !file.endsWith(".json")) continue;
      const sessionId = file.slice("session-".length, -".json".length);
      const record = this.readRecord(sessionId);
      if (projectNamespace !== undefined && record.projectNamespace !== projectNamespace) continue;
      summaries.push(toSummary(record));
    }
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async mutate(
    sessionId: string,
    expectedRevision: number | undefined,
    mutator: (record: SessionRecord) => void | Promise<void>,
  ): Promise<SessionRecord> {
    const release = await this.acquireLock(sessionId);
    try {
      const current = this.readRecord(sessionId);
      assertExpectedRevision(current, expectedRevision);
      const draft = structuredClone(current);
      await mutator(draft);
      draft.schemaVersion = 1;
      draft.sessionId = current.sessionId;
      draft.createdAt = current.createdAt;
      draft.revision = current.revision + 1;
      draft.updatedAt = new Date().toISOString();
      const validated = parseSessionRecord(draft);
      atomicWriteJson(this.directory, this.sessionPath(sessionId), validated);
      return validated;
    } finally {
      release();
    }
  }

  async reset(sessionId: string, expectedRevision?: number): Promise<SessionRecord> {
    return this.mutate(sessionId, expectedRevision, record => {
      record.thoughtHistory = [];
      record.branches = {};
      record.activeStrategy = null;
      record.stageState = { currentStage: null, stageHistory: [] };
    });
  }

  async fork(sessionId: string, options: CreateSessionOptions = {}): Promise<SessionRecord> {
    const source = await this.read(sessionId);
    return this.createFromState(source, {
      name: options.name ?? (source.name ? `${source.name}-fork` : undefined),
      projectNamespace: options.projectNamespace ?? source.projectNamespace ?? undefined,
    });
  }

  async createFromState(
    state: Pick<SessionRecord, "thoughtHistory" | "branches" | "activeStrategy" | "stageState">,
    options: CreateSessionOptions = {},
  ): Promise<SessionRecord> {
    const created = await this.create(options);
    const copied: SessionRecord = {
      ...created,
      thoughtHistory: structuredClone(state.thoughtHistory).map(thought => ({ ...thought, sessionId: created.sessionId })),
      branches: Object.fromEntries(
        Object.entries(structuredClone(state.branches)).map(([name, thoughts]) => [
          name,
          thoughts.map(thought => ({ ...thought, sessionId: created.sessionId })),
        ]),
      ),
      activeStrategy: state.activeStrategy,
      stageState: structuredClone(state.stageState),
    };
    const validated = parseSessionRecord(copied);
    atomicWriteJson(this.directory, this.sessionPath(created.sessionId), validated);
    return validated;
  }

  async delete(sessionId: string, expectedRevision?: number): Promise<boolean> {
    const release = await this.acquireLock(sessionId);
    try {
      const current = this.readRecord(sessionId);
      assertExpectedRevision(current, expectedRevision);
      const path = this.sessionPath(sessionId);
      assertNoSymbolicLinks(path);
      unlinkSync(path);
      return true;
    } finally {
      release();
    }
  }

  private readRecord(sessionId: string): SessionRecord {
    const path = this.sessionPath(sessionId);
    const raw = readUtf8FileNoFollow(this.directory, path);
    if (raw === null) throw new SessionNotFoundError(sessionId);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Corrupt session '${sessionId}': ${error instanceof Error ? error.message : String(error)}`);
    }
    const record = parseSessionRecord(parsed);
    if (record.sessionId !== sessionId) {
      throw new Error(`Session file/name mismatch for '${sessionId}'`);
    }
    return record;
  }

  private sessionPath(sessionId: string): string {
    assertSessionId(sessionId);
    return join(this.directory, `session-${sessionId}.json`);
  }

  private lockPath(sessionId: string): string {
    assertSessionId(sessionId);
    return join(this.directory, `session-${sessionId}.lock`);
  }

  private async acquireLock(sessionId: string): Promise<() => void> {
    ensurePrivateDirectory(this.directory);
    const path = this.lockPath(sessionId);
    const deadline = Date.now() + this.lockTimeoutMs;
    while (true) {
      assertNoSymbolicLinks(path);
      try {
        const fd = openSync(path, "wx", 0o600);
        try {
          writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`, "utf-8");
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        return () => {
          if (!existsSync(path)) return;
          assertNoSymbolicLinks(path);
          unlinkSync(path);
        };
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
        if (this.recoverStaleLock(path)) continue;
        if (Date.now() >= deadline) throw new SessionLockTimeoutError(sessionId, this.lockTimeoutMs);
        await delay(Math.min(25, Math.max(1, deadline - Date.now())));
      }
    }
  }

  private recoverStaleLock(path: string): boolean {
    assertNoSymbolicLinks(path);
    const age = Date.now() - statSync(path).mtimeMs;
    if (age < this.staleLockMs) return false;
    let ownerPid: number | undefined;
    try {
      const owner = JSON.parse(readUtf8FileNoFollow(this.directory, path) ?? "null");
      if (Number.isInteger(owner?.pid)) ownerPid = owner.pid;
    } catch {
      // A stale malformed lock has no trustworthy live owner.
    }
    if (ownerPid !== undefined && processIsAlive(ownerPid)) return false;
    unlinkSync(path);
    return true;
  }
}

function assertSessionId(sessionId: string): void {
  if (!SESSION_ID.test(sessionId)) throw new Error(`Invalid sessionId: ${sessionId}`);
}

function assertExpectedRevision(record: SessionRecord, expectedRevision?: number): void {
  if (expectedRevision !== undefined && expectedRevision !== record.revision) {
    throw new RevisionConflictError(record.sessionId, expectedRevision, record.revision);
  }
}

function normalizeMetadata(value: string | undefined, label: string): string | null {
  if (value === undefined) return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 128) {
    throw new Error(`Invalid session ${label}: expected 1-128 non-whitespace characters`);
  }
  return normalized;
}

function toSummary(record: SessionRecord): SessionSummary {
  return {
    sessionId: record.sessionId,
    name: record.name,
    projectNamespace: record.projectNamespace,
    revision: record.revision,
    thoughtCount: record.thoughtHistory.length,
    branchCount: Object.keys(record.branches).length,
    activeStrategy: record.activeStrategy,
    currentStage: record.stageState.currentStage,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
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
