import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ThoughtStore } from "../engine/thought-store.js";
import type { DeepThinkConfig } from "../types.js";
import { Analyzer } from "../engine/analyzer.js";
import { ExportEngine } from "../engine/exporter.js";

export function registerReflectTool(server: McpServer, store: ThoughtStore, config: DeepThinkConfig): void {
  const analyzer = new Analyzer(config);
  const exporter = new ExportEngine();

  server.registerTool(
    "reflect",
    {
      title: "Reflect",
      description: `Analyze the thought chain to detect patterns, issues, and gaps. This is the key differentiator from sequential thinking — it actively reads and analyzes your reasoning.

Use reflect to:
- Check if you're going in circles (circular reasoning detection)
- Find contradictions between thoughts
- Get a progress summary
- Identify gaps in your analysis
- Analyze reasoning quality trends via structured metaCognition output
- Check your reasoning against project-specific best practices (if .deep-think.json is configured)
- Export a human-readable Markdown report or Mermaid flowchart diagram

Focus modes:
- "all": Full analysis (default) — includes metaCognition if reasoningQuality data exists
- "progress": How far along and what's been covered
- "contradictions": Find conflicting thoughts
- "gaps": What reasoning steps are missing
- "patterns": Detect circular reasoning, anchoring, scope creep
- "meta-cognition": Focused analysis — returns structured metaCognition object with distribution, trend, and weakSpots

Output format:
- format="json" (default): Structured JSON with summary, patterns[], suggestions[], practiceViolations[], progress, metaCognition
- format="markdown": Human-readable report with thought chain, analysis, and suggestions — great for sharing or archiving
- format="mermaid": Flowchart diagram source code — paste into any Mermaid renderer to visualize the thought flow, branches, and quality

The quality of reflection improves when thoughts include tags, confidence scores, assumptions, reasoningQuality, and meta_thought.`,
      inputSchema: {
        focus: z.enum(["all", "progress", "contradictions", "gaps", "patterns", "meta-cognition"]).optional().describe("What aspect to analyze (default: all)"),
        format: z.enum(["json", "markdown", "mermaid"]).optional().describe("Output format: json (default, structured data), markdown (human-readable report), mermaid (flowchart diagram)"),
      },
    },
    async (args) => {
      const history = store.getHistory();

      if (history.length === 0) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ summary: "No thoughts to reflect on yet.", patterns: [], suggestions: ["Start thinking first using the 'think' tool."], practiceViolations: [], progress: { totalThoughts: 0, uniqueTopics: 0, branchesExplored: 0, averageConfidence: null, confidenceTrend: "unknown", estimatedCompletion: 0 } }, null, 2) }],
        };
      }

      const focus = args.focus ?? "all";
      const format = args.format ?? "json";
      const result = analyzer.analyze(history, store.getBranches(), store.getActiveStrategy(), focus);

      if (format === "markdown") {
        const exported = exporter.toMarkdown(history, store.getBranches(), result, store.getActiveStrategy());
        return {
          content: [{ type: "text" as const, text: exported.content }],
        };
      }

      if (format === "mermaid") {
        const exported = exporter.toMermaid(history, store.getBranches());
        return {
          content: [{ type: "text" as const, text: exported.content }],
        };
      }

      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
      };
    }
  );
}
