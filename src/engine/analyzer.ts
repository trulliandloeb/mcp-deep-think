import type { StoredThought, DeepThinkConfig, ReflectionResult, DetectedPattern, PracticeViolation, ProgressSummary, MetaCognitionAnalysis } from "../types.js";

const STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "shall", "can", "need", "dare", "ought",
  "used", "to", "of", "in", "for", "on", "with", "at", "by", "from",
  "as", "into", "through", "during", "before", "after", "above", "below",
  "between", "out", "off", "over", "under", "again", "further", "then",
  "once", "here", "there", "when", "where", "why", "how", "all", "each",
  "every", "both", "few", "more", "most", "other", "some", "such", "no",
  "nor", "not", "only", "own", "same", "so", "than", "too", "very",
  "just", "because", "but", "and", "or", "if", "while", "this", "that",
  "these", "those", "it", "its", "i", "we", "you", "they", "he", "she",
  "what", "which", "who", "whom", "think", "thought", "about",
]);

export function tokenize(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .split(/\s+/)
    .filter(w => w.length > 2 && !STOP_WORDS.has(w));
  return new Set(words);
}

export function jaccardSimilarity(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 && setB.size === 0) return 0;

  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }

  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export class Analyzer {
  private config: DeepThinkConfig;

  constructor(config: DeepThinkConfig) {
    this.config = config;
  }

  analyze(
    history: StoredThought[],
    branches: Record<string, StoredThought[]>,
    activeStrategy: string | null,
    focus: "all" | "progress" | "contradictions" | "gaps" | "patterns" | "meta-cognition"
  ): ReflectionResult {
    const patterns: DetectedPattern[] = [];
    const suggestions: string[] = [];
    const violations: PracticeViolation[] = [];
    let metaCognition: MetaCognitionAnalysis | undefined;

    if (focus === "all" || focus === "patterns") {
      patterns.push(...this.detectCircular(history));
    }

    if (focus === "all" || focus === "contradictions") {
      patterns.push(...this.detectContradictions(history));
    }

    if (focus === "all" || focus === "gaps") {
      suggestions.push(...this.detectGaps(history, activeStrategy));
    }

    if (focus === "all" || focus === "meta-cognition") {
      const mcResult = this.analyzeMetaCognition(history);
      suggestions.push(...mcResult.suggestions);
      metaCognition = mcResult.structured;
    }

    if (focus === "all") {
      violations.push(...this.checkPractices(history));
    }

    const progress = this.summarizeProgress(history, branches);
    const summary = this.buildSummary(history, patterns, progress);

    if (patterns.length === 0 && focus !== "progress" && focus !== "meta-cognition") {
      suggestions.push("No issues detected. Reasoning chain looks consistent so far.");
    }

    return { summary, patterns, suggestions, practiceViolations: violations, progress, metaCognition };
  }

  private detectCircular(history: StoredThought[]): DetectedPattern[] {
    const patterns: DetectedPattern[] = [];
    const threshold = this.config.reflection.circularThreshold;
    const tokenSets = history.map(t => tokenize(t.thought));

    for (let i = 0; i < history.length; i++) {
      for (let j = i + 2; j < history.length; j++) {
        const sim = jaccardSimilarity(tokenSets[i]!, tokenSets[j]!);
        if (sim > threshold) {
          patterns.push({
            type: "circular",
            description: `Thoughts ${history[i]!.thoughtNumber} and ${history[j]!.thoughtNumber} share ${Math.round(sim * 100)}% similarity — possible circular reasoning`,
            involvedThoughts: [history[i]!.thoughtNumber, history[j]!.thoughtNumber],
            severity: sim > 0.8 ? "critical" : "warning",
          });
        }
      }
    }

    return patterns;
  }

  private detectContradictions(history: StoredThought[]): DetectedPattern[] {
    const patterns: DetectedPattern[] = [];
    const negationPairs = [
      ["should", "should not"], ["must", "must not"], ["can", "cannot"],
      ["will", "will not"], ["is", "is not"], ["are", "are not"],
      ["recommend", "avoid"], ["yes", "no"], ["true", "false"],
      ["good", "bad"], ["increase", "decrease"], ["add", "remove"],
    ];

    for (let i = 0; i < history.length; i++) {
      const textI = history[i]!.thought.toLowerCase();
      for (let j = i + 1; j < history.length; j++) {
        const textJ = history[j]!.thought.toLowerCase();

        for (const [pos, neg] of negationPairs) {
          if ((textI.includes(pos!) && textJ.includes(neg!)) ||
              (textI.includes(neg!) && textJ.includes(pos!))) {
            const tokensI = tokenize(history[i]!.thought);
            const tokensJ = tokenize(history[j]!.thought);
            const sim = jaccardSimilarity(tokensI, tokensJ);

            // Only flag if the thoughts are about the same topic (some word overlap)
            if (sim > 0.2) {
              patterns.push({
                type: "contradiction",
                description: `Thoughts ${history[i]!.thoughtNumber} and ${history[j]!.thoughtNumber} may contradict on "${pos}/${neg}"`,
                involvedThoughts: [history[i]!.thoughtNumber, history[j]!.thoughtNumber],
                severity: "warning",
              });
              break;
            }
          }
        }
      }
    }

    return patterns;
  }

  private detectGaps(history: StoredThought[], activeStrategy: string | null): string[] {
    const gaps: string[] = [];

    // Check if assumptions are being tracked
    const hasAssumptions = history.some(t => t.assumptions && t.assumptions.length > 0);
    if (!hasAssumptions && history.length >= 3) {
      gaps.push("No assumptions have been made explicit. Consider documenting key assumptions.");
    }

    // Check if evidence is being tracked
    const hasEvidence = history.some(t => t.evidence && t.evidence.length > 0);
    if (!hasEvidence && history.length >= 5) {
      gaps.push("No evidence has been cited. Consider linking conclusions to supporting data.");
    }

    // Check confidence coverage
    const withConfidence = history.filter(t => t.confidence !== undefined);
    if (withConfidence.length < history.length * 0.5 && history.length >= 3) {
      gaps.push("Less than half of thoughts have confidence scores. Tracking confidence improves analysis.");
    }

    // Check branch exploration
    if (history.length >= 8 && Object.keys(history.filter(t => t.branchId)).length === 0) {
      gaps.push("No alternative approaches explored. Consider branching to evaluate alternatives.");
    }

    return gaps;
  }

  private checkPractices(history: StoredThought[]): PracticeViolation[] {
    const violations: PracticeViolation[] = [];
    const { rules, antiPatterns } = this.config.practices;

    for (const thought of history) {
      const textLower = thought.thought.toLowerCase();

      for (const antiPattern of antiPatterns) {
        const keywords = tokenize(antiPattern);
        const thoughtTokens = tokenize(thought.thought);
        const sim = jaccardSimilarity(keywords, thoughtTokens);

        if (sim > 0.3) {
          violations.push({
            rule: antiPattern,
            thoughtNumber: thought.thoughtNumber,
            explanation: `Thought ${thought.thoughtNumber} may involve an anti-pattern: "${antiPattern}"`,
          });
        }
      }
    }

    return violations;
  }

  private summarizeProgress(history: StoredThought[], branches: Record<string, StoredThought[]>): ProgressSummary {
    const confidences = history
      .map(t => t.confidence)
      .filter((c): c is number => c !== undefined);

    const avgConfidence = confidences.length > 0
      ? confidences.reduce((a, b) => a + b, 0) / confidences.length
      : null;

    let confidenceTrend: "rising" | "falling" | "stable" | "unknown" = "unknown";
    if (confidences.length >= 3) {
      const firstHalf = confidences.slice(0, Math.floor(confidences.length / 2));
      const secondHalf = confidences.slice(Math.floor(confidences.length / 2));
      const avgFirst = firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length;
      const avgSecond = secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length;

      if (avgSecond - avgFirst > 0.1) confidenceTrend = "rising";
      else if (avgFirst - avgSecond > 0.1) confidenceTrend = "falling";
      else confidenceTrend = "stable";
    }

    const allTags = history.flatMap(t => t.tags ?? []);
    const uniqueTopics = new Set(allTags).size;

    const lastThought = history[history.length - 1];
    const estimatedCompletion = lastThought
      ? Math.min(100, Math.round((lastThought.thoughtNumber / lastThought.totalThoughts) * 100))
      : 0;

    return {
      totalThoughts: history.length,
      uniqueTopics,
      branchesExplored: Object.keys(branches).length,
      averageConfidence: avgConfidence,
      confidenceTrend,
      estimatedCompletion,
    };
  }

  private buildSummary(history: StoredThought[], patterns: DetectedPattern[], progress: ProgressSummary): string {
    const parts: string[] = [];
    parts.push(`${progress.totalThoughts} thoughts recorded, ~${progress.estimatedCompletion}% complete.`);

    if (progress.branchesExplored > 0) {
      parts.push(`${progress.branchesExplored} branch(es) explored.`);
    }

    if (progress.averageConfidence !== null) {
      parts.push(`Average confidence: ${Math.round(progress.averageConfidence * 100)}% (${progress.confidenceTrend}).`);
    }

    const critical = patterns.filter(p => p.severity === "critical");
    if (critical.length > 0) {
      parts.push(`${critical.length} critical issue(s) detected.`);
    }

    return parts.join(" ");
  }

  // Sprint 1: Meta-cognition analysis based on reasoning_quality
  private analyzeMetaCognition(history: StoredThought[]): { suggestions: string[]; structured?: MetaCognitionAnalysis } {
    const suggestions: string[] = [];

    // Analyze reasoning_quality distribution
    const withQuality = history.filter(t => t.reasoningQuality !== undefined);
    if (withQuality.length === 0) {
      if (history.length >= 3) {
        suggestions.push("No reasoning quality self-assessments found. Adding reasoningQuality to thoughts enables meta-cognitive analysis.");
      }
      return { suggestions };
    }

    const qualityCounts = { low: 0, medium: 0, high: 0 };
    for (const t of withQuality) {
      qualityCounts[t.reasoningQuality!]++;
    }

    const total = withQuality.length;
    suggestions.push(`Reasoning quality distribution: ${qualityCounts.high} high, ${qualityCounts.medium} medium, ${qualityCounts.low} low (out of ${total} assessed).`);

    // Detect low quality streak
    if (qualityCounts.low > total * 0.4) {
      suggestions.push(`⚠️ ${qualityCounts.low}/${total} steps self-rated as low quality. Consider pausing to re-evaluate your approach or switching strategy.`);
    }

    // Detect quality trend (first half vs second half)
    let trend: 'improving' | 'declining' | 'stable' | 'insufficient-data' = 'insufficient-data';
    if (withQuality.length >= 4) {
      const qualityScore = (q: string) => q === 'high' ? 3 : q === 'medium' ? 2 : 1;
      const mid = Math.floor(withQuality.length / 2);
      const firstHalf = withQuality.slice(0, mid).map(t => qualityScore(t.reasoningQuality!));
      const secondHalf = withQuality.slice(mid).map(t => qualityScore(t.reasoningQuality!));
      const avgFirst = firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length;
      const avgSecond = secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length;

      if (avgSecond - avgFirst > 0.5) {
        trend = 'improving';
        suggestions.push("📈 Reasoning quality is improving over the chain — approach seems to be working.");
      } else if (avgFirst - avgSecond > 0.5) {
        trend = 'declining';
        suggestions.push("📉 Reasoning quality is declining. The current approach may be hitting diminishing returns.");
      } else {
        trend = 'stable';
      }
    }

    // Detect low quality + low confidence combo
    const weakSpots: number[] = [];
    const lowQualityLowConfidence = history.filter(t =>
      t.reasoningQuality === 'low' && t.confidence !== undefined && t.confidence < 0.4
    );
    if (lowQualityLowConfidence.length > 0) {
      weakSpots.push(...lowQualityLowConfidence.map(t => t.thoughtNumber));
      const nums = weakSpots.join(', ');
      suggestions.push(`Thoughts ${nums} have both low quality and low confidence — these are weak links that may need revisiting.`);
    }

    // Sprint 2: Detect uncertainty signals in meta_thought
    const withMetaThought = history.filter(t => t.meta_thought && t.meta_thought.trim().length > 0);
    if (withMetaThought.length > 0) {
      const uncertaintySignals = [
        "unsure", "uncertain", "assumption", "assume", "guess", "might be wrong",
        "not confident", "speculating", "hand-waving", "bias", "biased",
        "overlooking", "missing", "gap", "weak", "risky", "questionable",
      ];
      const flagged: Array<{ num: number; signals: string[] }> = [];
      for (const t of withMetaThought) {
        const text = t.meta_thought!.toLowerCase();
        const found = uncertaintySignals.filter(s => text.includes(s));
        if (found.length > 0) {
          flagged.push({ num: t.thoughtNumber, signals: found });
          if (!weakSpots.includes(t.thoughtNumber)) {
            weakSpots.push(t.thoughtNumber);
          }
        }
      }
      if (flagged.length > 0) {
        const details = flagged.map(f => `#${f.num} (${f.signals.join(', ')})`).join('; ');
        suggestions.push(`Meta-thought uncertainty detected in ${flagged.length} step(s): ${details}. Consider addressing these before concluding.`);
      }
      suggestions.push(`${withMetaThought.length}/${history.length} thoughts include meta-thought self-reflection.`);
    }

    const structured: MetaCognitionAnalysis = {
      assessed: total,
      total: history.length,
      distribution: qualityCounts,
      trend,
      weakSpots,
    };

    return { suggestions, structured };
  }
}
