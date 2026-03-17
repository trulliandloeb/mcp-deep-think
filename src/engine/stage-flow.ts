// ============================================================================
// Stage Flow Engine — Strategy-guided stage transitions
// ============================================================================

import { createRequire } from "module";
const require = createRequire(import.meta.url);
const stageData: Record<string, StageDefinition> = require("./strategy-stages.json");

export interface StageDefinition {
  stages: string[];
  transitions: Record<string, string[]>;
  descriptions: Record<string, string>;
}

export interface StageState {
  currentStage: string | null;
  stageHistory: string[];
}

export interface StageFlowResult {
  currentStage: string | null;
  nextValidStages: string[];
  stageProgress: string | null;
  stageDescription: string | null;
  stageWarning: string | null;
}

const STAGE_DEFINITIONS = stageData;

/**
 * Get the stage definition for a strategy.
 * Returns null for strategies without defined stages (custom strategies).
 */
export function getStageDefinition(strategy: string): StageDefinition | null {
  return STAGE_DEFINITIONS[strategy] ?? null;
}

/**
 * Check if a strategy has stage flow defined.
 */
export function hasStageFlow(strategy: string): boolean {
  return strategy in STAGE_DEFINITIONS;
}

/**
 * Validate a stage transition and compute the result.
 */
export function processStageTransition(
  strategy: string,
  requestedStage: string | undefined,
  currentState: StageState
): StageFlowResult {
  const def = getStageDefinition(strategy);

  // No stage flow for this strategy — pass through
  if (!def) {
    return {
      currentStage: requestedStage ?? currentState.currentStage,
      nextValidStages: [],
      stageProgress: null,
      stageDescription: null,
      stageWarning: null,
    };
  }

  // No stage requested — return current state with hints
  if (!requestedStage) {
    const current = currentState.currentStage;
    const nextValid = current ? (def.transitions[current] ?? []) : [def.stages[0]!];

    return {
      currentStage: current,
      nextValidStages: nextValid,
      stageProgress: current
        ? `${def.stages.indexOf(current) + 1}/${def.stages.length} (${current})`
        : `0/${def.stages.length} (not started)`,
      stageDescription: current ? (def.descriptions[current] ?? null) : null,
      stageWarning: current
        ? null
        : `Strategy "${strategy}" has a stage flow. Consider starting with stage: "${def.stages[0]}"`,
    };
  }

  // Validate the requested stage exists
  if (!def.stages.includes(requestedStage)) {
    return {
      currentStage: currentState.currentStage,
      nextValidStages: currentState.currentStage
        ? (def.transitions[currentState.currentStage] ?? [])
        : [def.stages[0]!],
      stageProgress: currentState.currentStage
        ? `${def.stages.indexOf(currentState.currentStage) + 1}/${def.stages.length} (${currentState.currentStage})`
        : `0/${def.stages.length}`,
      stageDescription: null,
      stageWarning: `Unknown stage "${requestedStage}" for strategy "${strategy}". Valid stages: [${def.stages.join(", ")}]`,
    };
  }

  // First stage — no transition to validate
  if (!currentState.currentStage) {
    if (requestedStage !== def.stages[0]) {
      return {
        currentStage: null,
        nextValidStages: [def.stages[0]!],
        stageProgress: `0/${def.stages.length}`,
        stageDescription: def.descriptions[def.stages[0]!] ?? null,
        stageWarning: `Strategy "${strategy}" should start at stage "${def.stages[0]}", not "${requestedStage}".`,
      };
    }

    // Valid first stage
    return {
      currentStage: requestedStage,
      nextValidStages: def.transitions[requestedStage] ?? [],
      stageProgress: `1/${def.stages.length} (${requestedStage})`,
      stageDescription: def.descriptions[requestedStage] ?? null,
      stageWarning: null,
    };
  }

  // Validate transition
  const validNext = def.transitions[currentState.currentStage] ?? [];

  if (!validNext.includes(requestedStage)) {
    return {
      currentStage: currentState.currentStage,
      nextValidStages: validNext,
      stageProgress: `${def.stages.indexOf(currentState.currentStage) + 1}/${def.stages.length} (${currentState.currentStage})`,
      stageDescription: def.descriptions[currentState.currentStage] ?? null,
      stageWarning: `Invalid stage transition: "${requestedStage}" cannot follow "${currentState.currentStage}". Valid next stages: [${validNext.join(", ")}]`,
    };
  }

  // Valid transition
  return {
    currentStage: requestedStage,
    nextValidStages: def.transitions[requestedStage] ?? [],
    stageProgress: `${def.stages.indexOf(requestedStage) + 1}/${def.stages.length} (${requestedStage})`,
    stageDescription: def.descriptions[requestedStage] ?? null,
    stageWarning: null,
  };
}

/**
 * Get stage info for strategize tool display.
 */
export function getStageInfo(strategy: string): { stages: string[]; descriptions: Record<string, string> } | null {
  const def = getStageDefinition(strategy);
  if (!def) return null;
  return { stages: def.stages, descriptions: def.descriptions };
}
