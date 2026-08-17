import type { StoredThought, ReflectionResult, ExportResult } from "../types.js";

// ============================================================================
// Export Engine — Markdown reports + Mermaid flowcharts
// ============================================================================

export class ExportEngine {

  // ---------- Markdown Report ----------

  toMarkdown(
    history: StoredThought[],
    branches: Record<string, StoredThought[]>,
    reflection: ReflectionResult,
    strategy: string | null,
  ): ExportResult {
    const branchNames = Object.keys(branches);
    const now = new Date().toISOString();
    const lines: string[] = [];

    // Header
    lines.push(`# Deep Think Report${strategy ? `: ${strategy}` : ""}`);
    lines.push("");
    lines.push(`> Generated: ${now.slice(0, 19).replace("T", " ")} | ${history.length} thoughts | ${branchNames.length} branches`);
    lines.push("");

    // Summary
    lines.push("## Summary");
    lines.push("");
    lines.push(reflection.summary);
    lines.push("");

    // Thought Chain
    lines.push("## Thought Chain");
    lines.push("");
    for (const t of history) {
      const rqBadge = this.rqBadge(t.reasoningQuality);
      const stageStr = t.stage ? ` · stage: ${t.stage}` : "";
      lines.push(`### Step ${t.thoughtNumber}${rqBadge}${stageStr}`);
      lines.push("");
      // Thought text — truncate long content, full in details
      if (t.thought.length > 300) {
        lines.push(`> ${t.thought.slice(0, 300)}…`);
        lines.push("");
        lines.push("<details><summary>Full text</summary>");
        lines.push("");
        lines.push(t.thought);
        lines.push("");
        lines.push("</details>");
      } else {
        lines.push(`> ${t.thought.replace(/\n/g, "\n> ")}`);
      }
      lines.push("");

      // Metadata line
      const meta: string[] = [];
      if (t.confidence != null) meta.push(`confidence: ${t.confidence}`);
      if (t.tags?.length) meta.push(`tags: [${t.tags.join(", ")}]`);
      if (t.isRevision) meta.push(`revises: #${t.revisesThought}`);
      if (t.branchId) meta.push(`branch: ${t.branchId}`);
      if (meta.length) lines.push(`- ${meta.join(" | ")}`);

      // Meta-thought
      if (t.meta_thought) {
        lines.push(`- 🧠 meta\\_thought: *${t.meta_thought}*`);
      }
      lines.push("");
    }

    // Branches
    if (branchNames.length > 0) {
      lines.push("## Branches");
      lines.push("");
      for (const name of branchNames) {
        const bThoughts = branches[name];
        lines.push(`### Branch: ${name} (${bThoughts.length} thoughts)`);
        lines.push("");
        for (const t of bThoughts) {
          const rqBadge = this.rqBadge(t.reasoningQuality);
          lines.push(`- **Step ${t.thoughtNumber}**${rqBadge}: ${this.truncate(t.thought, 120)}`);
        }
        lines.push("");
      }
    }

    // Analysis
    lines.push("## Analysis");
    lines.push("");

    // Patterns
    if (reflection.patterns.length > 0) {
      lines.push("### Patterns Detected");
      lines.push("");
      for (const p of reflection.patterns) {
        const icon = p.severity === "critical" ? "❌" : p.severity === "warning" ? "⚠️" : "ℹ️";
        lines.push(`- ${icon} **${p.type}** (${p.severity}): ${p.description} — thoughts: [${p.involvedThoughts.join(", ")}]`);
      }
      lines.push("");
    }

    // Meta-Cognition
    if (reflection.metaCognition) {
      const mc = reflection.metaCognition;
      lines.push("### Meta-Cognition");
      lines.push("");
      lines.push(`- Assessed: ${mc.assessed}/${mc.total}`);
      const trendIcon = mc.trend === "improving" ? "📈" : mc.trend === "declining" ? "📉" : "➡️";
      lines.push(`- Distribution: high=${mc.distribution.high}, medium=${mc.distribution.medium}, low=${mc.distribution.low}`);
      lines.push(`- Trend: ${mc.trend} ${trendIcon}`);
      if (mc.weakSpots.length > 0) {
        lines.push(`- Weak spots: ${mc.weakSpots.map(n => `#${n}`).join(", ")}`);
      }
      lines.push("");
    }

    // Practice Violations
    if (reflection.practiceViolations.length > 0) {
      lines.push("### Practice Violations");
      lines.push("");
      for (const v of reflection.practiceViolations) {
        lines.push(`- **#${v.thoughtNumber}** — ${v.rule}: ${v.explanation}`);
      }
      lines.push("");
    }

    // Progress
    const prog = reflection.progress;
    lines.push("### Progress");
    lines.push("");
    lines.push(`| Metric | Value |`);
    lines.push(`|--------|-------|`);
    lines.push(`| Total thoughts | ${prog.totalThoughts} |`);
    lines.push(`| Unique topics | ${prog.uniqueTopics} |`);
    lines.push(`| Branches explored | ${prog.branchesExplored} |`);
    lines.push(`| Avg confidence | ${prog.averageConfidence ?? "N/A"} |`);
    lines.push(`| Confidence trend | ${prog.confidenceTrend} |`);
    lines.push(`| Est. completion | ${Math.round(prog.estimatedCompletion)}% |`);
    lines.push("");

    // Suggestions
    if (reflection.suggestions.length > 0) {
      lines.push("## Suggestions");
      lines.push("");
      for (const [i, s] of reflection.suggestions.entries()) {
        lines.push(`${i + 1}. ${s}`);
      }
      lines.push("");
    }

    return {
      format: "markdown",
      content: lines.join("\n"),
      metadata: {
        thoughts: history.length,
        branches: branchNames.length,
        strategy,
        exportedAt: now,
      },
    };
  }

  // ---------- Mermaid Flowchart ----------

  toMermaid(
    history: StoredThought[],
    branches: Record<string, StoredThought[]>,
  ): ExportResult {
    const lines: string[] = ["flowchart TD"];
    const styles: string[] = [];
    const now = new Date().toISOString();

    const mainHistory = history.filter(thought => !thought.branchId);

    // Main chain nodes
    for (const t of mainHistory) {
      const nodeId = `T${t.thoughtNumber}`;
      const label = this.mermaidLabel(t);
      lines.push(`    ${nodeId}[${label}]`);

      // Style by rQ
      const style = this.rqStyle(t.reasoningQuality, nodeId);
      if (style) styles.push(style);
    }

    // Main chain edges
    for (let i = 1; i < mainHistory.length; i++) {
      const prev = mainHistory[i - 1];
      const curr = mainHistory[i];
      const prevId = `T${prev.thoughtNumber}`;
      const currId = `T${curr.thoughtNumber}`;

      if (curr.isRevision && curr.revisesThought != null) {
        // Revision: dashed arrow back to revised thought
        lines.push(`    ${prevId} --> ${currId}`);
        lines.push(`    ${currId} -.->|revises| T${curr.revisesThought}`);
      } else {
        lines.push(`    ${prevId} --> ${currId}`);
      }
    }

    // Branch nodes + edges
    for (const [branchName, bThoughts] of Object.entries(branches)) {
      if (bThoughts.length === 0) continue;
      const first = bThoughts[0];
      const safeName = this.escapeMermaid(branchName);

      for (const t of bThoughts) {
        const nodeId = `B_${branchName.replace(/[^a-zA-Z0-9]/g, "_")}_${t.thoughtNumber}`;
        const label = this.mermaidLabel(t);
        lines.push(`    ${nodeId}[${label}]`);
        const style = this.rqStyle(t.reasoningQuality, nodeId);
        if (style) styles.push(style);
      }

      // Edge from branch point to first branch thought
      if (first.branchFromThought != null) {
        const bFirstId = `B_${branchName.replace(/[^a-zA-Z0-9]/g, "_")}_${first.thoughtNumber}`;
        lines.push(`    T${first.branchFromThought} -. "${safeName}" .-> ${bFirstId}`);
      }

      // Branch internal edges
      for (let i = 1; i < bThoughts.length; i++) {
        const prev = bThoughts[i - 1];
        const curr = bThoughts[i];
        const bn = branchName.replace(/[^a-zA-Z0-9]/g, "_");
        lines.push(`    B_${bn}_${prev.thoughtNumber} --> B_${bn}_${curr.thoughtNumber}`);
      }
    }

    // Append styles
    if (styles.length > 0) {
      lines.push("");
      lines.push(...styles);
    }

    return {
      format: "mermaid",
      content: lines.join("\n"),
      metadata: {
        thoughts: history.length,
        branches: Object.keys(branches).length,
        strategy: null,
        exportedAt: now,
      },
    };
  }

  // ---------- Helpers ----------

  private mermaidLabel(t: StoredThought): string {
    const text = this.truncate(t.thought, 40);
    const rqIcon = t.reasoningQuality === "high" ? " ✅"
                 : t.reasoningQuality === "low" ? " ❌"
                 : t.reasoningQuality === "medium" ? " ⚠️" : "";
    const raw = `#${t.thoughtNumber}: ${text}${rqIcon}`;
    return `"${this.escapeMermaid(raw)}"`;
  }

  private escapeMermaid(s: string): string {
    return s
      .replace(/"/g, "'")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/&(?!lt;|gt;|amp;)/g, "&amp;");
  }

  private rqStyle(rq: string | undefined, nodeId: string): string | null {
    if (rq === "low") return `    style ${nodeId} fill:#fee,stroke:#f66`;
    if (rq === "high") return `    style ${nodeId} fill:#efe,stroke:#6c6`;
    return null;
  }

  private rqBadge(rq: string | undefined): string {
    if (rq === "high") return " (rQ: high ✅)";
    if (rq === "medium") return " (rQ: medium ⚠️)";
    if (rq === "low") return " (rQ: low ❌)";
    return "";
  }

  private truncate(s: string, max: number): string {
    const oneLine = s.replace(/\n/g, " ").trim();
    return oneLine.length > max ? oneLine.slice(0, max) + "…" : oneLine;
  }
}
