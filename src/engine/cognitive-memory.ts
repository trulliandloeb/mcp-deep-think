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
import { acquireFileLock } from "../persistence/file-lock.js";
import { tokenizeTerms } from "./tokenizer.js";

interface LibraryData {
  schemaVersion: 1;
  revision: number;
  nodes: MemoryNode[];
  meta: { created: string; lastModified: string };
}

function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
  const length = tokens.length || 1;
  for (const [token, count] of tf) tf.set(token, count / length);
  return tf;
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;
  for (const [token, value] of a) {
    magnitudeA += value * value;
    dot += value * (b.get(token) ?? 0);
  }
  for (const value of b.values()) magnitudeB += value * value;
  const denominator = Math.sqrt(magnitudeA) * Math.sqrt(magnitudeB);
  return denominator === 0 ? 0 : dot / denominator;
}

export class CognitiveMemory {
  private readonly baseDir: string;
  private readonly enabled: boolean;
  private readonly maxNodes: number;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
  private compatibilityLibrary: string;

  constructor(config: DeepThinkConfig) {
    this.enabled = config.memory.enabled;
    this.compatibilityLibrary = config.memory.library;
    this.maxNodes = config.memory.maxNodes;
    this.baseDir = resolve(config.memory.directory);
    this.lockTimeoutMs = config.persistence.lockTimeoutMs;
    this.staleLockMs = config.persistence.staleLockMs;
    assertSafeLogicalName(this.compatibilityLibrary, "memory library");
    if (this.enabled) {
      ensurePrivateDirectory(this.baseDir);
      this.readLibrary(this.compatibilityLibrary);
    }
  }

  async store(
    content: string,
    type: MemoryNodeType,
    tags: string[],
    sourceThought?: number,
    library?: string,
  ): Promise<MemoryNode> {
    const selected = this.selectLibrary(library);
    let stored: MemoryNode | undefined;
    await this.mutateLibrary(selected, data => {
      if (data.nodes.length >= this.maxNodes) {
        throw new Error(`Memory library '${selected}' reached maxNodes (${this.maxNodes}).`);
      }
      stored = {
        id: this.generateId(),
        type,
        content,
        tags,
        connections: [],
        timestamp: new Date().toISOString(),
        sourceThought,
      };
      data.nodes.push(stored);
    });
    return stored!;
  }

  async query(queryText: string, limit = 5, library?: string): Promise<Array<{ node: MemoryNode; score: number }>> {
    const data = this.readLibrary(this.selectLibrary(library));
    const queryTf = termFrequency(tokenizeTerms(queryText));
    return data.nodes
      .map(node => ({
        node,
        score: cosineSimilarity(queryTf, termFrequency(tokenizeTerms(`${node.content} ${node.tags.join(" ")}`))),
      }))
      .filter(result => result.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, limit);
  }

  async connect(
    sourceId: string,
    targetId: string,
    relation: MemoryRelation,
    library?: string,
  ): Promise<{ success: boolean; error?: string }> {
    const selected = this.selectLibrary(library);
    let result: { success: boolean; error?: string } = { success: false };
    await this.mutateLibrary(selected, data => {
      const source = data.nodes.find(node => node.id === sourceId);
      const target = data.nodes.find(node => node.id === targetId);
      if (!source) {
        result = { success: false, error: `Source node '${sourceId}' not found` };
        return;
      }
      if (!target) {
        result = { success: false, error: `Target node '${targetId}' not found` };
        return;
      }
      if (source.connections.some(connection => connection.targetId === targetId && connection.relation === relation)) {
        result = { success: false, error: "Connection already exists" };
        return;
      }
      source.connections.push({ targetId, relation });
      result = { success: true };
    }, false);
    return result;
  }

  async getNode(id: string, library?: string): Promise<MemoryNode | undefined> {
    return this.readLibrary(this.selectLibrary(library)).nodes.find(node => node.id === id);
  }

  async getConnected(
    id: string,
    library?: string,
  ): Promise<Array<{ node: MemoryNode; relation: MemoryRelation; direction: "outgoing" | "incoming" }>> {
    const nodes = this.readLibrary(this.selectLibrary(library)).nodes;
    const results: Array<{ node: MemoryNode; relation: MemoryRelation; direction: "outgoing" | "incoming" }> = [];
    const source = nodes.find(node => node.id === id);
    if (source) {
      for (const connection of source.connections) {
        const target = nodes.find(node => node.id === connection.targetId);
        if (target) results.push({ node: target, relation: connection.relation, direction: "outgoing" });
      }
    }
    for (const node of nodes) {
      for (const connection of node.connections) {
        if (connection.targetId === id) results.push({ node, relation: connection.relation, direction: "incoming" });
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

  async switchLibrary(library: string): Promise<{ previous: string; current: string; nodeCount: number; revision: number }> {
    assertSafeLogicalName(library, "memory library");
    const previous = this.compatibilityLibrary;
    const data = this.readLibrary(library);
    this.compatibilityLibrary = library;
    return { previous, current: library, nodeCount: data.nodes.length, revision: data.revision };
  }

  async getStats(library?: string): Promise<{
    library: string;
    revision: number;
    nodeCount: number;
    connectionCount: number;
    byType: Record<string, number>;
  }> {
    const selected = this.selectLibrary(library);
    const data = this.readLibrary(selected);
    const byType: Record<string, number> = {};
    let connectionCount = 0;
    for (const node of data.nodes) {
      byType[node.type] = (byType[node.type] ?? 0) + 1;
      connectionCount += node.connections.length;
    }
    return { library: selected, revision: data.revision, nodeCount: data.nodes.length, connectionCount, byType };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  defaultLibrary(): string {
    return this.compatibilityLibrary;
  }

  private selectLibrary(library?: string): string {
    const selected = library ?? this.compatibilityLibrary;
    assertSafeLogicalName(selected, "memory library");
    return selected;
  }

  private async mutateLibrary(
    library: string,
    mutator: (data: LibraryData) => void | Promise<void>,
    saveWhenUnchanged = true,
  ): Promise<LibraryData> {
    const release = await acquireFileLock({
      baseDirectory: this.baseDir,
      lockPath: join(this.baseDir, `${library}.lock`),
      label: `memory library ${library}`,
      timeoutMs: this.lockTimeoutMs,
      staleLockMs: this.staleLockMs,
    });
    try {
      const data = this.readLibrary(library);
      const before = JSON.stringify(data.nodes);
      await mutator(data);
      if (saveWhenUnchanged || JSON.stringify(data.nodes) !== before) {
        data.schemaVersion = 1;
        data.revision += 1;
        data.meta.lastModified = new Date().toISOString();
        atomicWriteJson(this.baseDir, this.filePath(library), data);
      }
      return data;
    } finally {
      release();
    }
  }

  private readLibrary(library: string): LibraryData {
    const raw = readUtf8FileNoFollow(this.baseDir, this.filePath(library));
    if (raw === null) {
      const now = new Date().toISOString();
      return { schemaVersion: 1, revision: 0, nodes: [], meta: { created: now, lastModified: now } };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Corrupt memory library '${library}': ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const data = parseLibraryData(parsed);
      validateGraph(data, library);
      return data;
    } catch (error) {
      throw new Error(`Invalid memory library '${library}': ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private filePath(library: string): string {
    assertSafeLogicalName(library, "memory library");
    return join(this.baseDir, `${library}.json`);
  }

  private generateId(): string {
    return `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }
}

function validateGraph(data: LibraryData, library: string): void {
  const ids = new Set<string>();
  for (const node of data.nodes) {
    if (ids.has(node.id)) throw new Error(`Duplicate node ID '${node.id}' in '${library}'`);
    ids.add(node.id);
  }
  for (const node of data.nodes) {
    for (const connection of node.connections) {
      if (!ids.has(connection.targetId)) {
        throw new Error(`Dangling connection '${node.id}' -> '${connection.targetId}' in '${library}'`);
      }
    }
  }
}
