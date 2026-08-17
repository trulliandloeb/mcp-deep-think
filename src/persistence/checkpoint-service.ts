import type { ThoughtStore } from "../engine/thought-store.js";
import type { CheckpointData, CheckpointInfo, DeepThinkConfig } from "../types.js";
import { FileStore } from "./file-store.js";

export type AutoCheckpointResult =
  | { saved: false }
  | { saved: true; name: string };

export class CheckpointService {
  private readonly store: ThoughtStore;
  private readonly config: DeepThinkConfig;
  private readonly fileStore: FileStore;

  constructor(store: ThoughtStore, config: DeepThinkConfig) {
    this.store = store;
    this.config = config;
    this.fileStore = new FileStore(
      config.persistence.directory,
      config.persistence.maxCheckpoints,
    );
  }

  async save(name = `manual-${Date.now()}`, metadata: Record<string, unknown> = {}): Promise<{ name: string; thoughtCount: number }> {
    const state = this.store.serialize();
    const checkpoint: CheckpointData = {
      name,
      timestamp: new Date().toISOString(),
      sessionId: state.sessionId,
      thoughtHistory: state.thoughtHistory,
      branches: state.branches,
      activeStrategy: state.activeStrategy,
      stageState: state.stageState,
      metadata,
    };
    await this.fileStore.save(name, checkpoint);
    return { name, thoughtCount: state.thoughtHistory.length };
  }

  async maybeAutoSave(): Promise<AutoCheckpointResult> {
    if (!this.config.persistence.autoSave) return { saved: false };

    const history = this.store.getHistory();
    const count = history.length;
    const intervalTriggered = count > 0 && count % this.config.thinking.autoCheckpointEvery === 0;
    const activeStrategy = this.store.getActiveStrategy();
    const customStrategy = this.config.strategies.custom.find(strategy => strategy.name === activeStrategy);
    const currentStage = history.at(-1)?.stage;
    const strategyTriggered = currentStage !== undefined && customStrategy?.checkpoints.includes(currentStage) === true;
    if (!intervalTriggered && !strategyTriggered) {
      return { saved: false };
    }

    const session = this.store.getSessionId().replace(/-/g, "").slice(0, 12);
    const name = `auto-${session}-${count}`;
    await this.save(name, {
      automatic: true,
      thoughtCount: count,
      trigger: strategyTriggered ? "strategy-checkpoint" : "interval",
    });
    return { saved: true, name };
  }

  async load(name: string): Promise<{ name: string; thoughtCount: number }> {
    const checkpoint = await this.fileStore.load(name);
    if (!checkpoint) {
      throw new Error(`Checkpoint not found: ${name}`);
    }
    this.store.restore({
      thoughtHistory: checkpoint.thoughtHistory,
      branches: checkpoint.branches,
      activeStrategy: checkpoint.activeStrategy,
      sessionId: checkpoint.sessionId,
      stageState: checkpoint.stageState,
    });
    return { name, thoughtCount: checkpoint.thoughtHistory.length };
  }

  async list(): Promise<CheckpointInfo[]> {
    const checkpoints = await this.fileStore.list();
    return checkpoints.map(checkpoint => ({
      name: checkpoint.name,
      timestamp: checkpoint.timestamp,
      thoughtCount: checkpoint.thoughtHistory.length,
      branchCount: Object.keys(checkpoint.branches).length,
      strategy: checkpoint.activeStrategy,
      currentStage: checkpoint.stageState?.currentStage ?? null,
    }));
  }

  async delete(name: string): Promise<boolean> {
    return this.fileStore.delete(name);
  }
}
