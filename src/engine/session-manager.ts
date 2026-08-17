import type { DeepThinkConfig, SessionRecord, SessionSummary } from "../types.js";
import { ThoughtStore } from "./thought-store.js";
import {
  type CreateSessionOptions,
  SessionRepository,
} from "../persistence/session-repository.js";

export class SessionManager {
  private readonly config: DeepThinkConfig;
  private readonly repository: SessionRepository;

  constructor(config: DeepThinkConfig, repository = new SessionRepository(config)) {
    this.config = config;
    this.repository = repository;
  }

  create(options?: CreateSessionOptions): Promise<SessionRecord> {
    return this.repository.create(options);
  }

  readRecord(sessionId: string): Promise<SessionRecord> {
    return this.repository.read(sessionId);
  }

  list(projectNamespace?: string): Promise<SessionSummary[]> {
    return this.repository.list(projectNamespace);
  }

  reset(sessionId: string, expectedRevision?: number): Promise<SessionRecord> {
    return this.repository.reset(sessionId, expectedRevision);
  }

  fork(sessionId: string, options?: CreateSessionOptions): Promise<SessionRecord> {
    return this.repository.fork(sessionId, options);
  }

  createFromState(
    state: Pick<SessionRecord, "thoughtHistory" | "branches" | "activeStrategy" | "stageState">,
    options?: CreateSessionOptions,
  ): Promise<SessionRecord> {
    return this.repository.createFromState(state, options);
  }

  delete(sessionId: string, expectedRevision?: number): Promise<boolean> {
    return this.repository.delete(sessionId, expectedRevision);
  }

  async read<T>(sessionId: string, reader: (store: ThoughtStore, record: SessionRecord) => T | Promise<T>): Promise<{ result: T; record: SessionRecord }> {
    const record = await this.repository.read(sessionId);
    const store = this.hydrate(record);
    return { result: await reader(store, record), record };
  }

  async mutate<T>(
    sessionId: string,
    expectedRevision: number | undefined,
    mutator: (store: ThoughtStore, record: SessionRecord) => T | Promise<T>,
  ): Promise<{ result: T; record: SessionRecord }> {
    let result: T | undefined;
    const record = await this.repository.mutate(sessionId, expectedRevision, async draft => {
      const store = this.hydrate(draft);
      result = await mutator(store, draft);
      const state = store.serialize();
      draft.thoughtHistory = state.thoughtHistory;
      draft.branches = state.branches;
      draft.activeStrategy = state.activeStrategy;
      draft.stageState = state.stageState;
    });
    return { result: result as T, record };
  }

  summary(record: SessionRecord): SessionSummary {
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

  private hydrate(record: SessionRecord): ThoughtStore {
    const store = new ThoughtStore(this.config);
    store.restore({
      thoughtHistory: structuredClone(record.thoughtHistory),
      branches: structuredClone(record.branches),
      activeStrategy: record.activeStrategy,
      sessionId: record.sessionId,
      stageState: structuredClone(record.stageState),
    });
    return store;
  }
}
