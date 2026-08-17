import type { DeepThinkConfig, Strategy } from "../types.js";
import { BUILT_IN_STRATEGIES } from "./strategies.js";

export function getAllStrategies(config: DeepThinkConfig): Strategy[] {
  const custom: Strategy[] = config.strategies.custom.map(strategy => ({
    name: strategy.name,
    description: strategy.description,
    steps: strategy.steps,
    guidingQuestions: [],
    reflectChecks: [],
    whenToUse: strategy.description,
  }));
  return [...BUILT_IN_STRATEGIES, ...custom];
}

export function isKnownStrategy(config: DeepThinkConfig, strategy: string): boolean {
  return getAllStrategies(config).some(candidate => candidate.name === strategy);
}
