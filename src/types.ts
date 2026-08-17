// ============================================================================
// Core Thought Types
// ============================================================================

export interface ThoughtData {
  // Sequential Thinking compatible fields
  thought: string;
  thoughtNumber: number;
  totalThoughts: number;
  nextThoughtNeeded: boolean;
  isRevision?: boolean;
  revisesThought?: number;
  branchFromThought?: number;
  branchId?: string;
  needsMoreThoughts?: boolean;

  // Deep Think extensions
  strategy?: string;
  confidence?: number;
  tags?: string[];
  dependsOn?: number[];
  assumptions?: string[];
  evidence?: string[];

  // Sprint 1: Stage flow + Meta-cognition
  stage?: string;
  reasoningQuality?: 'low' | 'medium' | 'high';

  // Sprint 2: Experimental meta-thought
  meta_thought?: string;
}

export interface StoredThought extends ThoughtData {
  timestamp: string;
  sessionId: string;
}

// ============================================================================
// Tool Response Types
// ============================================================================

export interface ThinkResponse {
  thoughtNumber: number;
  totalThoughts: number;
  nextThoughtNeeded: boolean;
  branches: string[];
  thoughtHistoryLength: number;
  activeStrategy: string | null;
  feedback: string[];
  // Sprint 1: Stage flow
  currentStage: string | null;
  nextValidStages: string[];
  stageProgress: string | null;
  autoCheckpoint: { saved: boolean; name?: string; error?: string };
}

export interface ReflectionResult {
  summary: string;
  patterns: DetectedPattern[];
  suggestions: string[];
  practiceViolations: PracticeViolation[];
  progress: ProgressSummary;
  metaCognition?: MetaCognitionAnalysis;
}

export interface MetaCognitionAnalysis {
  assessed: number;
  total: number;
  distribution: { low: number; medium: number; high: number };
  trend: 'improving' | 'declining' | 'stable' | 'insufficient-data';
  weakSpots: number[];
}

export interface DetectedPattern {
  type: 'circular' | 'contradiction' | 'anchoring' | 'scope-creep' | 'diminishing';
  description: string;
  involvedThoughts: number[];
  severity: 'info' | 'warning' | 'critical';
}

export interface PracticeViolation {
  rule: string;
  thoughtNumber: number;
  explanation: string;
}

export interface ProgressSummary {
  totalThoughts: number;
  uniqueTopics: number;
  branchesExplored: number;
  averageConfidence: number | null;
  confidenceTrend: 'rising' | 'falling' | 'stable' | 'unknown';
  estimatedCompletion: number;
}

// ============================================================================
// Branch Types
// ============================================================================

export interface BranchInfo {
  id: string;
  fromThought: number;
  thoughtCount: number;
  summary: string;
}

export interface BranchComparison {
  branchA: string;
  branchB: string;
  agreements: string[];
  disagreements: string[];
  uniqueToA: string[];
  uniqueToB: string[];
}

export interface MergeResult {
  mergedFrom: string[];
  conclusion: string;
  winningBranch: string | null;
  rationale: string;
  mergedThoughtNumber: number;
}

// ============================================================================
// Checkpoint Types
// ============================================================================

export interface CheckpointData {
  name: string;
  timestamp: string;
  sessionId: string;
  thoughtHistory: StoredThought[];
  branches: Record<string, StoredThought[]>;
  activeStrategy: string | null;
  stageState: { currentStage: string | null; stageHistory: string[] };
  metadata: Record<string, unknown>;
}

export interface CheckpointInfo {
  name: string;
  timestamp: string;
  thoughtCount: number;
  branchCount: number;
  strategy: string | null;
  currentStage: string | null;
}

// ============================================================================
// Native Session Types (v0.6)
// ============================================================================

export interface SessionRecord {
  schemaVersion: 1;
  sessionId: string;
  name: string | null;
  projectNamespace: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  thoughtHistory: StoredThought[];
  branches: Record<string, StoredThought[]>;
  activeStrategy: string | null;
  stageState: { currentStage: string | null; stageHistory: string[] };
}

export interface SessionSummary {
  sessionId: string;
  name: string | null;
  projectNamespace: string | null;
  revision: number;
  thoughtCount: number;
  branchCount: number;
  activeStrategy: string | null;
  currentStage: string | null;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// Strategy Types
// ============================================================================

export interface Strategy {
  name: string;
  description: string;
  steps: string[];
  guidingQuestions: string[];
  reflectChecks: string[];
  whenToUse: string;
}

// ============================================================================
// Cognitive Memory Types (Sprint 2)
// ============================================================================

export type MemoryNodeType = 'thought' | 'hypothesis' | 'evidence' | 'conclusion';
export type MemoryRelation = 'supports' | 'contradicts' | 'refines' | 'depends-on' | 'generalizes' | 'exemplifies';

export interface MemoryConnection {
  targetId: string;
  relation: MemoryRelation;
}

export interface MemoryNode {
  id: string;
  type: MemoryNodeType;
  content: string;
  tags: string[];
  connections: MemoryConnection[];
  timestamp: string;
  sourceThought?: number;
}

export interface MemoryConfig {
  enabled: boolean;
  library: string;
  autoStore: boolean;
  autoRecall: boolean;
  directory: string;
  maxNodes: number;
}

// ============================================================================
// Export Types (Sprint 3)
// ============================================================================

export type ExportFormat = 'json' | 'markdown' | 'mermaid';

export interface ExportResult {
  format: 'markdown' | 'mermaid';
  content: string;
  metadata: {
    thoughts: number;
    branches: number;
    strategy: string | null;
    exportedAt: string;
  };
}

// ============================================================================
// Configuration Types
// ============================================================================

export interface DeepThinkConfig {
  project: ProjectConfig;
  thinking: ThinkingConfig;
  practices: PracticesConfig;
  strategies: StrategiesConfig;
  reflection: ReflectionConfig;
  persistence: PersistenceConfig;
  memory: MemoryConfig;
}

export interface ProjectConfig {
  name: string;
  type: string;
  language: string;
  description: string;
}

export interface ThinkingConfig {
  defaultStrategy: string | null;
  maxThoughts: number;
  autoCheckpointEvery: number;
  confidenceThreshold: number;
}

export interface PracticesConfig {
  rules: string[];
  antiPatterns: string[];
  reviewChecklist: string[];
}

export interface StrategiesConfig {
  custom: CustomStrategy[];
}

export interface CustomStrategy {
  name: string;
  description: string;
  steps: string[];
  checkpoints: string[];
}

export interface ReflectionConfig {
  alwaysCheck: string[];
  circularThreshold: number;
  contradictionSensitivity: 'low' | 'medium' | 'high';
}

export interface PersistenceConfig {
  directory: string;
  stateDirectory: string;
  maxCheckpoints: number;
  autoSave: boolean;
  lockTimeoutMs: number;
  staleLockMs: number;
}
