import { lstatSync, readdirSync } from "fs";
import { join, resolve } from "path";
import type { DeepThinkConfig, MemoryNode, MemoryNodeType, MemoryRelation } from "../types.js";
import { parseLibraryData } from "../persistence/data-schemas.js";
import {
  assertNoSymbolicLinks,
  assertSafeLogicalName,
  atomicWriteJson,
  ensurePrivateDirectory,
  readUtf8FileNoFollow,
} from "../persistence/safe-json-file.js";

// ============================================================================
// Term-frequency helpers (Unicode support is added in the reasoning task)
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
    .filter(word => word.length > 1 && !STOP_WORDS.has(word));
}

function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const token of tokens) {
    tf.set(token, (tf.get(token) ?? 0) + 1);
  }
  const length = tokens.length || 1;
  for (const [token, count] of tf) {
    tf.set(token, count / length);
  }
  return tf;
}

function cosineSimilarity(tfA: Map<string, number>, tfB: Map<string, number>): number {
  let dot = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;
  for (const [token, value] of tfA) {
    magnitudeA += value * value;
    dot += value * (tfB.get(token) ?? 0);
  }
  for (const value of tfB.values()) {
    magnitudeB += value * value;
  }
  const denominator = Math.sqrt(magnitudeA) * Math.sqrt(magnitudeB);
  return denominator === 0 ? 0 : dot / denominator;
}

// ============================================================================
// CognitiveMemory — Knowledge Graph with term-frequency retrieval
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
  private maxNodes: number;
  private createdAt = new Date().toISOString();

  constructor(config: DeepThinkConfig) {
    this.enabled = config.memory.enabled;
    this.activeLibrary = config.memory.library;
    this.maxNodes = config.memory.maxNodes;
    assertSafeLogicalName(this.activeLibrary, "memory library");
    this.baseDir = resolve(config.memory.directory);

    if (this.enabled) {
      ensurePrivateDirectory(this.baseDir);
      this.load();
    }
  }

  store(content: string, type: MemoryNodeType, tags: string[], sourceThought?: number): MemoryNode {
    if (this.nodes.length >= this.maxNodes) {
      throw new Error(`Memory library '${this.activeLibrary}' reached maxNodes (${this.maxNodes}).`);
    }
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
    return this.nodes
      .map(node => ({
        node,
        score: cosineSimilarity(queryTf, termFrequency(tokenize(`${node.content} ${node.tags.join(" ")}`))),
      }))
      .filter(result => result.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  connect(sourceId: string, targetId: string, relation: MemoryRelation): { success: boolean; error?: string } {
    const source = this.nodes.find(node => node.id === sourceId);
    const target = this.nodes.find(node => node.id === targetId);
    if (!source) return { success: false, error: `Source node '${sourceId}' not found` };
    if (!target) return { success: false, error: `Target node '${targetId}' not found` };
    if (source.connections.some(connection => connection.targetId === targetId && connection.relation === relation)) {
      return { success: false, error: "Connection already exists" };
    }

    source.connections.push({ targetId, relation });
    this.save();
    return { success: true };
  }

  getNode(id: string): MemoryNode | undefined {
    return this.nodes.find(node => node.id === id);
  }

  getConnected(id: string): Array<{ node: MemoryNode; relation: MemoryRelation; direction: "outgoing" | "incoming" }> {
    const results: Array<{ node: MemoryNode; relation: MemoryRelation; direction: "outgoing" | "incoming" }> = [];
    const source = this.nodes.find(node => node.id === id);
    if (source) {
      for (const connection of source.connections) {
        const target = this.nodes.find(node => node.id === connection.targetId);
        if (target) results.push({ node: target, relation: connection.relation, direction: "outgoing" });
      }
    }
    for (const node of this.nodes) {
      for (const connection of node.connections) {
        if (connection.targetId === id) {
          results.push({ node, relation: connection.relation, direction: "incoming" });
        }
      }
    }
    return results;
  }

  getLibraries(): string[] {
    ensurePrivateDirectory(this.baseDir);
    assertNoSymbolicLinks(this.baseDir);
    return readdirSync(this.baseDir)
      .filter(file => file.endsWith(".json"))
      .filter(file => {
        const path = join(this.baseDir, file);
        assertNoSymbolicLinks(path);
        return lstatSync(path).isFile();
      })
      .map(file => file.slice(0, -".json".length))
      .filter(name => {
        try {
          assertSafeLogicalName(name, "memory library");
          return true;
        } catch {
          return false;
        }
      });
  }

  switchLibrary(library: string): { previous: string; current: string; nodeCount: number } {
    assertSafeLogicalName(library, "memory library");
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

  private filePath(): string {
    assertSafeLogicalName(this.activeLibrary, "memory library");
    return join(this.baseDir, `${this.activeLibrary}.json`);
  }

  private load(): void {
    const path = this.filePath();
    const raw = readUtf8FileNoFollow(this.baseDir, path);
    if (raw === null) {
      this.nodes = [];
      this.createdAt = new Date().toISOString();
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Corrupt memory library '${this.activeLibrary}': ${error instanceof Error ? error.message : String(error)}`);
    }
    let data: LibraryData;
    try {
      data = parseLibraryData(parsed);
    } catch (error) {
      throw new Error(`Invalid memory library '${this.activeLibrary}': ${error instanceof Error ? error.message : String(error)}`);
    }
    this.nodes = data.nodes;
    this.createdAt = data.meta.created;
  }

  private save(): void {
    const data: LibraryData = {
      nodes: this.nodes,
      meta: {
        created: this.createdAt,
        lastModified: new Date().toISOString(),
      },
    };
    atomicWriteJson(this.baseDir, this.filePath(), data);
  }

  private generateId(): string {
    return `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }
}
