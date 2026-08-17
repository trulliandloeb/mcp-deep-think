import { join } from "path";
import type {
  CheckpointData,
  CheckpointInfo,
  DeepThinkConfig,
  SessionRecord,
} from "../types.js";
import type { SessionManager } from "../engine/session-manager.js";
import { FileStore } from "./file-store.js";
import { RevisionConflictError } from "./session-repository.js";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class SessionCheckpointService {
  private readonly config: DeepThinkConfig;
  private readonly sessions: SessionManager;
  private readonly legacyStore: FileStore;

  constructor(config: DeepThinkConfig, sessions: SessionManager) {
    this.config = config;
    this.sessions = sessions;
    this.legacyStore = new FileStore(config.persistence.directory, config.persistence.maxCheckpoints);
  }

  async save(
    sessionId: string,
    name = `manual-${Date.now()}`,
    expectedRevision?: number,
  ): Promise<{ name: string; thoughtCount: number; revision: number }> {
    const record = await this.sessions.readRecord(sessionId);
    if (expectedRevision !== undefined && expectedRevision !== record.revision) {
      throw new RevisionConflictError(sessionId, expectedRevision, record.revision);
    }
    await this.store(sessionId).save(name, checkpointFromRecord(record, name, {}));
    return { name, thoughtCount: record.thoughtHistory.length, revision: record.revision };
  }

  async maybeAutoSave(record: SessionRecord): Promise<{ saved: false } | { saved: true; name: string }> {
    if (!this.config.persistence.autoSave) return { saved: false };
    const count = record.thoughtHistory.length;
    const intervalTriggered = count > 0 && count % this.config.thinking.autoCheckpointEvery === 0;
    const custom = this.config.strategies.custom.find(strategy => strategy.name === record.activeStrategy);
    const currentStage = record.thoughtHistory.at(-1)?.stage;
    const strategyTriggered = currentStage !== undefined && custom?.checkpoints.includes(currentStage) === true;
    if (!intervalTriggered && !strategyTriggered) return { saved: false };

    const name = `auto-${record.sessionId.replace(/-/g, "").slice(0, 12)}-${count}`;
    await this.store(record.sessionId).save(name, checkpointFromRecord(record, name, {
      automatic: true,
      thoughtCount: count,
      revision: record.revision,
      trigger: strategyTriggered ? "strategy-checkpoint" : "interval",
    }));
    return { saved: true, name };
  }

  async list(sessionId: string): Promise<CheckpointInfo[]> {
    return (await this.store(sessionId).list()).map(toInfo);
  }

  async delete(sessionId: string, name: string): Promise<boolean> {
    return this.store(sessionId).delete(name);
  }

  async restore(
    sessionId: string,
    name: string,
    expectedRevision?: number,
  ): Promise<SessionRecord> {
    const checkpoint = await this.store(sessionId).load(name);
    if (!checkpoint) throw new Error(`Checkpoint not found: ${name}`);
    const outcome = await this.sessions.mutate(sessionId, expectedRevision, store => {
      store.restore({
        thoughtHistory: checkpoint.thoughtHistory.map(thought => ({ ...thought, sessionId })),
        branches: Object.fromEntries(
          Object.entries(checkpoint.branches).map(([branch, thoughts]) => [
            branch,
            thoughts.map(thought => ({ ...thought, sessionId })),
          ]),
        ),
        activeStrategy: checkpoint.activeStrategy,
        sessionId,
        stageState: checkpoint.stageState,
      });
    });
    return outcome.record;
  }

  async fork(sessionId: string, name: string, newSessionName?: string): Promise<SessionRecord> {
    const checkpoint = await this.store(sessionId).load(name);
    if (!checkpoint) throw new Error(`Checkpoint not found: ${name}`);
    const source = await this.sessions.readRecord(sessionId);
    return this.sessions.createFromState(checkpoint, {
      name: newSessionName,
      projectNamespace: source.projectNamespace ?? undefined,
    });
  }

  async importLegacy(
    sessionId: string,
    name: string,
    expectedRevision?: number,
  ): Promise<SessionRecord> {
    const checkpoint = await this.legacyStore.load(name);
    if (!checkpoint) throw new Error(`Legacy checkpoint not found: ${name}`);
    const outcome = await this.sessions.mutate(sessionId, expectedRevision, store => {
      store.restore({
        thoughtHistory: checkpoint.thoughtHistory.map(thought => ({ ...thought, sessionId })),
        branches: Object.fromEntries(
          Object.entries(checkpoint.branches).map(([branch, thoughts]) => [
            branch,
            thoughts.map(thought => ({ ...thought, sessionId })),
          ]),
        ),
        activeStrategy: checkpoint.activeStrategy,
        sessionId,
        stageState: checkpoint.stageState,
      });
    });
    return outcome.record;
  }

  private store(sessionId: string): FileStore {
    if (!SESSION_ID.test(sessionId)) throw new Error(`Invalid sessionId: ${sessionId}`);
    return new FileStore(
      join(this.config.persistence.directory, `session-${sessionId}`),
      this.config.persistence.maxCheckpoints,
    );
  }
}

function checkpointFromRecord(
  record: SessionRecord,
  name: string,
  metadata: Record<string, unknown>,
): CheckpointData {
  return {
    name,
    timestamp: new Date().toISOString(),
    sessionId: record.sessionId,
    thoughtHistory: structuredClone(record.thoughtHistory),
    branches: structuredClone(record.branches),
    activeStrategy: record.activeStrategy,
    stageState: structuredClone(record.stageState),
    metadata,
  };
}

function toInfo(checkpoint: CheckpointData): CheckpointInfo {
  return {
    name: checkpoint.name,
    timestamp: checkpoint.timestamp,
    thoughtCount: checkpoint.thoughtHistory.length,
    branchCount: Object.keys(checkpoint.branches).length,
    strategy: checkpoint.activeStrategy,
    currentStage: checkpoint.stageState.currentStage,
  };
}
