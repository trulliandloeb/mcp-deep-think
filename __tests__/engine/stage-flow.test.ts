import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import {
  getStageDefinition,
  INLINE_STAGE_DATA,
  getStageInfo,
  hasStageFlow,
  processStageTransition,
  type StageState,
} from "../../src/engine/stage-flow.js";

describe("stage-flow", () => {
  it("keeps inline definitions synchronized with strategy-stages.json", () => {
    const path = fileURLToPath(new URL("../../src/engine/strategy-stages.json", import.meta.url));
    const fileDefinitions = JSON.parse(readFileSync(path, "utf-8"));

    expect(INLINE_STAGE_DATA).toEqual(fileDefinitions);
    for (const [name, expected] of Object.entries(fileDefinitions)) {
      expect(getStageDefinition(name)).toEqual(expected);
    }
  });

  it("returns initial hints and rejects unknown or skipped stages", () => {
    const initial = processStageTransition("first-principles", undefined, {
      currentStage: null,
      stageHistory: [],
    });
    expect(initial.nextValidStages).toEqual(["identify_problem"]);
    expect(initial.stageWarning).toMatch(/consider starting/i);

    const unknown = processStageTransition("first-principles", "missing", {
      currentStage: null,
      stageHistory: [],
    });
    expect(unknown.stageWarning).toMatch(/unknown stage/i);

    const skipped = processStageTransition("first-principles", "rebuild", {
      currentStage: "identify_problem",
      stageHistory: ["identify_problem"],
    });
    expect(skipped.stageWarning).toMatch(/invalid stage transition/i);
  });

  it("passes through custom strategies without a built-in flow", () => {
    const result = processStageTransition("custom", "review", {
      currentStage: null,
      stageHistory: [],
    });
    expect(result).toMatchObject({
      currentStage: "review",
      nextValidStages: [],
      stageWarning: null,
    });
    expect(hasStageFlow("custom")).toBe(false);
    expect(getStageInfo("custom")).toBeNull();
    expect(hasStageFlow("red-team")).toBe(true);
    expect(getStageInfo("red-team")?.stages).toHaveLength(6);
  });

  it("treats verified root cause as a terminal stage", () => {
    const stages = [
      "describe_symptoms",
      "ask_why",
      "map_causes",
      "eliminate_causes",
      "isolate_root",
      "verify",
    ];
    const state: StageState = { currentStage: null, stageHistory: [] };
    let finalResult;

    for (const stage of stages) {
      finalResult = processStageTransition("root-cause", stage, state);
      expect(finalResult.stageWarning).toBeNull();
      state.currentStage = stage;
      state.stageHistory.push(stage);
    }

    expect(finalResult?.currentStage).toBe("verify");
    expect(finalResult?.nextValidStages).toEqual([]);
    expect(finalResult?.stageProgress).toBe("6/6 (verify)");
  });
});
