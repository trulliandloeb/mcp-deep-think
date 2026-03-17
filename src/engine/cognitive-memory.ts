import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "fs";
import { join, resolve } from "path";
import type { DeepThinkConfig, MemoryNode, MemoryNodeType, MemoryRelation, MemoryConnection } from "../types.js";

// ============================================================================
// TF-IDF Helpers (zero dependencies)
// ============================================================================

const STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "been", "being",
  "have", "has", "had", "do", "does", "did", "will", "would", "could",
  "should", "may", "might", "shall", "can", "need", "to", "of", "in",
  "for", "on", "with", "at", "by", "from", "as", "into", "through",
  "about", "that", "this", "it", "its", "and", "or", "but", "not",
  "so", "if", "then", "than", "when", "what", "which", "who", "how",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(w => w.length > 1 && !STOP_WORDS.has(w));
}

function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) ?? 0) + 1);
  }
  // Normalize by document length
  const len = tokens.length || 1;
  for (const [k, v] of tf) {
    tf.set(k, v / len);
  }
  return tf;
}

function cosineSimilarity(tfA: Map<string, number>, tfB: Map<string, number>): number {
  let dot = 0, magA = 0, magB = 0;
  for (const [k, v] of tfA) {
    magA += v * v;
    const bv = tfB.get(k) ?? 0;
    dot += v * bv;
  }
  for (const [, v] of tfB) {
    magB += v * v;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

// ============================================================================
// CognitiveMemory — Knowledge Graph with TF-IDF retrieval
// ============================================================================

interface LibraryData {
  nodes: MemoryNode[];
  meta: { created: string; lastModified: string };
}

export class CognitiveMemory {
  private nodes: MemoryNode[] = [];
  private activeLibrary: string;
  private baseDir: string;
  private enabled: boolean;

  constructor(config: DeepThinkConfig) {
    this.enabled = config.memory.enabled;
    this.activeLibrary = config.memory.library;
    this.baseDir = resolve(".deep-think/memory");

    if (this.enabled) {
      this.ensureDir();
      this.load();
    }
  }

  // ---------- Public API ----------

  store(content: string, type: MemoryNodeType, tags: string[], sourceThought?: number): MemoryNode {
    const node: MemoryNode = {
      id: this.generateId(),
      type,
      content,
      tags,
      connections: [],
      timestamp: new Date().toISOString(),
      sourceThought,
    };
    this.nodes.push(node);
    this.save();
    return node;
  }

  query(queryText: string, limit = 5): Array<{ node: MemoryNode; score: number }> {
    if (this.nodes.length === 0) return [];

    const queryTf = termFrequency(tokenize(queryText));
    const scored = this.nodes.map(node => {
      const nodeTf = termFrequency(tokenize(node.content + " " + node.tags.join(" ")));
      return { node, score: cosineSimilarity(queryTf, nodeTf) };
    });

    return scored
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  connect(sourceId: string, targetId: string, relation: MemoryRelation): { success: boolean; error?: string } {
    const source = this.nodes.find(n => n.id === sourceId);
    const target = this.nodes.find(n => n.id === targetId);
    if (!source) return { success: false, error: `Source node '${sourceId}' not found` };
    if (!target) return { success: false, error: `Target node '${targetId}' not found` };

    // Avoid duplicate connections
    const exists = source.connections.some(c => c.targetId === targetId && c.relation === relation);
    if (exists) return { success: false, error: `Connection already exists` };

    source.connections.push({ targetId, relation });
    this.save();
    return { success: true };
  }

  getNode(id: string): MemoryNode | undefined {
    return this.nodes.find(n => n.id === id);
  }

  getConnected(id: string): Array<{ node: MemoryNode; relation: MemoryRelation; direction: 'outgoing' | 'incoming' }> {
    const results: Array<{ node: MemoryNode; relation: MemoryRelation; direction: 'outgoing' | 'incoming' }> = [];
    const source = this.nodes.find(n => n.id === id);

    if (source) {
      for (const conn of source.connections) {
        const target = this.nodes.find(n => n.id === conn.targetId);
        if (target) results.push({ node: target, relation: conn.relation, direction: 'outgoing' });
      }
    }

    // Also find incoming connections
    for (const node of this.nodes) {
      for (const conn of node.connections) {
        if (conn.targetId === id) {
          results.push({ node, relation: conn.relation, direction: 'incoming' });
        }
      }
    }

    return results;
  }

  getLibraries(): string[] {
    this.ensureDir();
    return readdirSync(this.baseDir)
      .filter(f => f.endsWith(".json"))
      .map(f => f.replace(".json", ""));
  }

  switchLibrary(library: string): { previous: string; current: string; nodeCount: number } {
    const previous = this.activeLibrary;
    this.activeLibrary = library;
    this.load();
    return { previous, current: library, nodeCount: this.nodes.length };
  }

  getStats(): { library: string; nodeCount: number; connectionCount: number; byType: Record<string, number> } {
    const byType: Record<string, number> = {};
    let connectionCount = 0;
    for (const node of this.nodes) {
      byType[node.type] = (byType[node.type] ?? 0) + 1;
      connectionCount += node.connections.length;
    }
    return { library: this.activeLibrary, nodeCount: this.nodes.length, connectionCount, byType };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  // ---------- Persistence ----------

  private ensureDir(): void {
    if (!existsSync(this.baseDir)) {
      mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private filePath(): string {
    return join(this.baseDir, `${this.activeLibrary}.json`);
  }

  private load(): void {
    const fp = this.filePath();
    if (!existsSync(fp)) {
      this.nodes = [];
      return;
    }
    try {
      const raw = readFileSync(fp, "utf-8");
      const data: LibraryData = JSON.parse(raw);
      this.nodes = data.nodes ?? [];
    } catch {
      console.error(`Warning: Failed to load memory library '${this.activeLibrary}', starting empty`);
      this.nodes = [];
    }
  }

  private save(): void {
    this.ensureDir();
    const data: LibraryData = {
      nodes: this.nodes,
      meta: {
        created: this.nodes[0]?.timestamp ?? new Date().toISOString(),
        lastModified: new Date().toISOString(),
      },
    };
    writeFileSync(this.filePath(), JSON.stringify(data, null, 2), "utf-8");
  }

  private generateId(): string {
    const ts = Date.now().toString(36);
    const rand = Math.random().toString(36).slice(2, 6);
    return `mem_${ts}_${rand}`;
  }
}
