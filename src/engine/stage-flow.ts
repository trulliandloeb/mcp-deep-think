// ============================================================================
// Stage Flow Engine — Strategy-guided stage transitions
// ============================================================================

import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";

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

// Inline stage data — used as fallback when JSON file is unavailable (bun compile)
const INLINE_STAGE_DATA: Record<string, StageDefinition> = {
  "first-principles": {
    stages: ["identify_problem", "list_assumptions", "challenge_assumptions", "find_fundamentals", "rebuild", "validate", "synthesize"],
    transitions: {
      identify_problem: ["list_assumptions"],
      list_assumptions: ["challenge_assumptions"],
      challenge_assumptions: ["find_fundamentals", "list_assumptions"],
      find_fundamentals: ["rebuild"],
      rebuild: ["validate"],
      validate: ["synthesize", "challenge_assumptions"],
      synthesize: [],
    },
    descriptions: {
      identify_problem: "Define the core problem or question clearly",
      list_assumptions: "Enumerate all assumptions being made",
      challenge_assumptions: "Test each assumption — is it actually true?",
      find_fundamentals: "Identify the ground truths that survive scrutiny",
      rebuild: "Reconstruct understanding from verified fundamentals",
      validate: "Check rebuilt understanding against requirements",
      synthesize: "Formulate final solution based on first principles",
    },
  },
  "red-team": {
    stages: ["state_position", "find_weaknesses", "construct_attacks", "evaluate_damage", "strengthen", "verdict"],
    transitions: {
      state_position: ["find_weaknesses"],
      find_weaknesses: ["construct_attacks"],
      construct_attacks: ["evaluate_damage"],
      evaluate_damage: ["strengthen", "find_weaknesses"],
      strengthen: ["verdict", "find_weaknesses"],
      verdict: [],
    },
    descriptions: {
      state_position: "State the current position or conclusion clearly",
      find_weaknesses: "Identify the weakest assumptions in the argument",
      construct_attacks: "Build the strongest counterarguments",
      evaluate_damage: "Assess how much damage the attacks do",
      strengthen: "Revise the position to address weaknesses",
      verdict: "Final assessment — does the position survive?",
    },
  },
  "convergent": {
    stages: ["enumerate_options", "define_criteria", "eliminate", "score", "compare_top", "decide"],
    transitions: {
      enumerate_options: ["define_criteria"],
      define_criteria: ["eliminate"],
      eliminate: ["score"],
      score: ["compare_top"],
      compare_top: ["decide", "define_criteria"],
      decide: [],
    },
    descriptions: {
      enumerate_options: "List all available options exhaustively",
      define_criteria: "Define and weight evaluation criteria",
      eliminate: "Remove options that fail must-have criteria",
      score: "Score remaining options against weighted criteria",
      compare_top: "Deep comparison of top 2-3 candidates",
      decide: "Make final decision with documented rationale",
    },
  },
  "divergent": {
    stages: ["seed", "generate", "branch_freely", "combine", "group", "select"],
    transitions: {
      seed: ["generate"],
      generate: ["branch_freely", "combine"],
      branch_freely: ["generate", "combine"],
      combine: ["group", "generate"],
      group: ["select"],
      select: [],
    },
    descriptions: {
      seed: "State the seed idea or problem",
      generate: "Generate ideas without filtering — quantity over quality",
      branch_freely: "Explore wild and unconventional ideas",
      combine: "Remix and combine existing ideas",
      group: "Cluster similar ideas into themes",
      select: "Select most promising ideas for deeper exploration",
    },
  },
  "root-cause": {
    stages: ["describe_symptoms", "ask_why", "map_causes", "eliminate_causes", "isolate_root", "verify"],
    transitions: {
      describe_symptoms: ["ask_why"],
      ask_why: ["ask_why", "map_causes"],
      map_causes: ["eliminate_causes"],
      eliminate_causes: ["isolate_root", "ask_why"],
      isolate_root: ["verify"],
      verify: ["ask_why"],
    },
    descriptions: {
      describe_symptoms: "Describe observed symptoms precisely",
      ask_why: "Ask 'why?' to dig deeper (repeat as needed)",
      map_causes: "Map potential causes (fishbone/Ishikawa)",
      eliminate_causes: "Rule out causes using evidence",
      isolate_root: "Identify the single root cause",
      verify: "Verify: if this is the cause, what else should be true?",
    },
  },
  "decision-matrix": {
    stages: ["define_decision", "list_options", "define_criteria", "assign_weights", "score", "calculate", "recommend"],
    transitions: {
      define_decision: ["list_options"],
      list_options: ["define_criteria"],
      define_criteria: ["assign_weights"],
      assign_weights: ["score"],
      score: ["calculate"],
      calculate: ["recommend", "define_criteria"],
      recommend: [],
    },
    descriptions: {
      define_decision: "Define the decision to be made",
      list_options: "List all viable options",
      define_criteria: "Define evaluation criteria (functional, non-functional, etc.)",
      assign_weights: "Assign weights to criteria (must total 100%)",
      score: "Score each option against each criterion (1-5)",
      calculate: "Calculate weighted scores",
      recommend: "Document recommendation with rationale",
    },
  },
};

// Load strategy stages JSON — supports both bundled (bun compile) and unbundled modes
function loadStageData(): Record<string, StageDefinition> {
  // First try: relative to this source file (unbundled / tsc output)
  try {
    const __dirname = dirname(fileURLToPath(import.meta.url));
    const jsonPath = resolve(__dirname, "strategy-stages.json");
    return JSON.parse(readFileSync(jsonPath, "utf-8"));
  } catch {
    // Fallback: bundled mode — use inline data
  }
  return INLINE_STAGE_DATA;
}

const STAGE_DEFINITIONS = loadStageData();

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
