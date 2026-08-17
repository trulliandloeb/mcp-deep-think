import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ThoughtStore } from "../engine/thought-store.js";
import type { SessionManager } from "../engine/session-manager.js";
import type { BranchComparison, BranchInfo, DeepThinkConfig, MergeResult } from "../types.js";
import { jaccardSimilarity, tokenize } from "../engine/analyzer.js";

interface BranchArgs {
  operation: "list" | "compare" | "merge";
  branchA?: string;
  branchB?: string;
  mergeConclusion?: string;
  winningBranch?: string;
  rationale?: string;
}

export function registerBranchTool(
  server: McpServer,
  legacyStore: ThoughtStore,
  _config: DeepThinkConfig,
  sessions: SessionManager,
): void {
  server.registerTool(
    "branch",
    {
      title: "Branch",
      description: "List, compare, or merge branches in one explicit reasoning session. Merge is a mutation and supports expectedRevision.",
      inputSchema: {
        operation: z.enum(["list", "compare", "merge"]),
        sessionId: z.string().uuid().optional(),
        expectedRevision: z.number().int().min(0).optional(),
        branchA: z.string().min(1).optional(),
        branchB: z.string().min(1).optional(),
        mergeConclusion: z.string().min(1).optional(),
        winningBranch: z.string().min(1).optional(),
        rationale: z.string().min(1).optional(),
      },
    },
    async args => {
      const branchArgs = args as BranchArgs & { sessionId?: string; expectedRevision?: number };
      try {
        if (branchArgs.sessionId) {
          if (branchArgs.operation === "merge") {
            const outcome = await sessions.mutate(branchArgs.sessionId, branchArgs.expectedRevision, store =>
              handleBranch(store, branchArgs),
            );
            return success({ ...outcome.result, sessionId: outcome.record.sessionId, revision: outcome.record.revision });
          }
          const outcome = await sessions.read(branchArgs.sessionId, store => handleBranch(store, branchArgs));
          return success({ ...outcome.result, sessionId: outcome.record.sessionId, revision: outcome.record.revision });
        }

        return success({
          ...handleBranch(legacyStore, branchArgs),
          sessionId: null,
          revision: null,
          warning: "Deprecated legacy state: pass sessionId for persistence and isolation.",
        });
      } catch (caught) {
        return error(caught instanceof Error ? caught.message : String(caught));
      }
    },
  );
}

function handleBranch(store: ThoughtStore, args: BranchArgs): Record<string, unknown> {
  if (args.operation === "list") {
    const branches = store.getBranches();
    const branchInfos: BranchInfo[] = Object.entries(branches).map(([id, thoughts]) => ({
      id,
      fromThought: thoughts[0]?.branchFromThought ?? 0,
      thoughtCount: thoughts.length,
      summary: thoughts.length > 0
        ? thoughts[thoughts.length - 1]!.thought.slice(0, 100) + (thoughts[thoughts.length - 1]!.thought.length > 100 ? "..." : "")
        : "(empty branch)",
    }));
    return { branches: branchInfos };
  }

  if (args.operation === "compare") {
    if (!args.branchA || !args.branchB) throw new Error("compare requires branchA and branchB");
    const thoughtsA = store.getBranch(args.branchA);
    const thoughtsB = store.getBranch(args.branchB);
    if (thoughtsA.length === 0 || thoughtsB.length === 0) {
      throw new Error(`Branch not found: ${thoughtsA.length === 0 ? args.branchA : args.branchB}`);
    }

    const agreements: string[] = [];
    const disagreements: string[] = [];
    const uniqueToA: string[] = [];
    const uniqueToB: string[] = [];
    for (const thoughtA of thoughtsA) {
      let bestSimilarity = 0;
      let bestMatch = "";
      for (const thoughtB of thoughtsB) {
        const similarity = jaccardSimilarity(tokenize(thoughtA.thought), tokenize(thoughtB.thought));
        if (similarity > bestSimilarity) {
          bestSimilarity = similarity;
          bestMatch = thoughtB.thought;
        }
      }
      if (bestSimilarity > 0.4 && polarity(thoughtA.thought) === polarity(bestMatch)) {
        agreements.push(thoughtA.thought.slice(0, 80));
      } else if (bestSimilarity > 0.2 && polarity(thoughtA.thought) !== polarity(bestMatch)) {
        disagreements.push(`A: ${thoughtA.thought.slice(0, 60)} | B: ${bestMatch.slice(0, 60)}`);
      } else {
        uniqueToA.push(thoughtA.thought.slice(0, 80));
      }
    }
    for (const thoughtB of thoughtsB) {
      const bestSimilarity = Math.max(...thoughtsA.map(thoughtA =>
        jaccardSimilarity(tokenize(thoughtB.thought), tokenize(thoughtA.thought))
      ));
      if (bestSimilarity <= 0.4) uniqueToB.push(thoughtB.thought.slice(0, 80));
    }
    const comparison: BranchComparison = {
      branchA: args.branchA,
      branchB: args.branchB,
      agreements,
      disagreements,
      uniqueToA,
      uniqueToB,
    };
    return comparison as unknown as Record<string, unknown>;
  }

  if (!args.branchA || !args.branchB || !args.mergeConclusion || !args.winningBranch || !args.rationale) {
    throw new Error("merge requires branchA, branchB, mergeConclusion, winningBranch, and rationale");
  }
  if (args.branchA === args.branchB) throw new Error("merge requires two distinct branches");
  const branchA = store.getBranch(args.branchA);
  const branchB = store.getBranch(args.branchB);
  if (branchA.length === 0 || branchB.length === 0) {
    throw new Error(`Branch not found: ${branchA.length === 0 ? args.branchA : args.branchB}`);
  }
  if (args.winningBranch !== args.branchA && args.winningBranch !== args.branchB) {
    throw new Error("winningBranch must be branchA or branchB");
  }
  const history = store.getHistory();
  const mergeThoughtNumber = Math.max(0, ...history.map(thought => thought.thoughtNumber)) + 1;
  store.addThought({
    thought: `[MERGE] ${args.mergeConclusion}`,
    thoughtNumber: mergeThoughtNumber,
    totalThoughts: mergeThoughtNumber,
    nextThoughtNeeded: false,
    tags: ["merge"],
  });
  const result: MergeResult = {
    mergedFrom: [args.branchA, args.branchB],
    conclusion: args.mergeConclusion,
    winningBranch: args.winningBranch,
    rationale: args.rationale,
    mergedThoughtNumber: mergeThoughtNumber,
  };
  return result as unknown as Record<string, unknown>;
}

function polarity(text: string): "positive" | "negative" {
  return /\b(?:not|no|never|cannot|can't|avoid|remove|decrease|false|bad)\b/i.test(text)
    ? "negative"
    : "positive";
}

function success(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function error(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
