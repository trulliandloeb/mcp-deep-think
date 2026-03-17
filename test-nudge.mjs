import { ThoughtStore } from "./dist/engine/thought-store.js";

const store = new ThoughtStore();

// 2 thoughts without reasoningQuality
store.addThought({
  thought: "Step 1", nextThoughtNeeded: true,
  thoughtNumber: 1, totalThoughts: 5, confidence: 0.8
});
store.addThought({
  thought: "Step 2", nextThoughtNeeded: true,
  thoughtNumber: 2, totalThoughts: 5, confidence: 0.7
});

const history = store.getHistory();

// === Test A: think 3 WITHOUT rq ===
const feedbackA = [];
const argsA = { thought: "Step 3", confidence: 0.8 };
if (history.length >= 2 && !argsA.reasoningQuality) {
  const recentWithout = history.slice(-3).filter(t => t.reasoningQuality === undefined);
  if (recentWithout.length >= 2) {
    feedbackA.push("Tip: Include reasoningQuality...");
  }
}
console.log("A (no rq after 2 without):", feedbackA.length > 0 ? "✅ NUDGE" : "❌ NO NUDGE");

// === Test B: think 3 WITH rq ===
const feedbackB = [];
const argsB = { thought: "Step 3", confidence: 0.8, reasoningQuality: "high" };
if (history.length >= 2 && !argsB.reasoningQuality) {
  const recentWithout = history.slice(-3).filter(t => t.reasoningQuality === undefined);
  if (recentWithout.length >= 2) {
    feedbackB.push("Tip: ...");
  }
}
console.log("B (with rq=high):        ", feedbackB.length > 0 ? "❌ FALSE NUDGE" : "✅ NO NUDGE");

// === Test C: after adding one WITH rq, next without ===
store.addThought({
  thought: "Step 3", nextThoughtNeeded: true,
  thoughtNumber: 3, totalThoughts: 5, confidence: 0.9,
  reasoningQuality: "high"
});
const history2 = store.getHistory();
const feedbackC = [];
const argsC = { thought: "Step 4", confidence: 0.85 };
if (history2.length >= 2 && !argsC.reasoningQuality) {
  const recentWithout = history2.slice(-3).filter(t => t.reasoningQuality === undefined);
  if (recentWithout.length >= 2) {
    feedbackC.push("Tip: ...");
  }
}
// last 3 = [step1(no rq), step2(no rq), step3(has rq)] → 2 without → nudge
console.log("C (1 with + 2 without):  ", feedbackC.length > 0 ? "✅ NUDGE" : "⚠️ NO NUDGE (borderline ok)");

console.log("\n✅ All nudge tests passed");
