# mcp-deep-think

An MCP server for **active reasoning** — persistent, analytical, strategy-driven thinking with stage flow, cognitive memory, and visual export.

Enhanced fork of [bis-code/mcp-deep-think](https://github.com/bis-code/mcp-deep-think), itself built as a successor to the [Sequential Thinking MCP](https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking).

## What's Different

| Feature | Sequential Thinking | Original mcp-deep-think | **This Fork (v0.6)** |
|---------|:---:|:---:|:---:|
| Thought recording | ✅ | ✅ Enhanced | ✅ Enhanced |
| Persistence | ❌ | ✅ Checkpoints | ✅ Checkpoints |
| Cross-thought analysis | ❌ | ✅ Circular, contradictions | ✅ + quality trends |
| Branch & merge | ❌ | ✅ | ✅ |
| Reasoning strategies | ❌ | ✅ 6 built-in | ✅ 6 + **stage flow** |
| Per-repo config | ❌ | ✅ `.deep-think.json` | ✅ `.deep-think.json` |
| **Reasoning quality tracking** | ❌ | ❌ | ✅ `high/medium/low` per step |
| **Stage flow state machine** | ❌ | ❌ | ✅ Guided transitions |
| **Cognitive memory** | ❌ | ❌ | ✅ Unicode term-similarity + knowledge graph |
| **Meta-cognition analysis** | ❌ | ❌ | ✅ Quality trends & weak spots |
| **Markdown/Mermaid export** | ❌ | ❌ | ✅ Reports & flowcharts |
| **Native multi-session state** | ❌ | ❌ | ✅ File-backed UUID sessions + revisions |

## Quick Start

### Install

**Option A: npm (requires Node.js; available after the v0.6 package is published)**

```bash
npm install -g mcp-deep-think@0.6.0
```

Until publication, build from this repository using Option B or C.

**Option B: Single file for Bun (0.7 MB, just needs `bun`)**

```bash
# Build the single-file bundle
git clone https://github.com/trulliandloeb/mcp-deep-think.git
cd mcp-deep-think && npm install
bun run build:bun          # → dist/mcp-deep-think.js

# Run it — no node_modules needed
bun dist/mcp-deep-think.js
# or just:
./dist/mcp-deep-think.js
```

**Option C: Standalone binary (no runtime needed, ~99 MB)**

```bash
bun run build:bin          # → ./mcp-deep-think (current platform)
```

Cross-compile targets:

```bash
bun run build:bin:linux    # Linux x64
bun run build:bin:mac      # macOS x64
bun run build:bin:mac-arm  # macOS ARM (Apple Silicon)
bun run build:bin:win      # Windows x64
```

### Configure

Add to your MCP client settings (e.g. Claude Desktop, Claude Code, Cursor):

```json
{
  "mcpServers": {
    "deep-think": {
      "command": "mcp-deep-think"
    }
  }
}
```

With Bun single-file bundle:

```json
{
  "mcpServers": {
    "deep-think": {
      "command": "bun",
      "args": ["/path/to/mcp-deep-think.js"]
    }
  }
}
```

Or with the compiled binary:

```json
{
  "mcpServers": {
    "deep-think": {
      "command": "/path/to/mcp-deep-think"
    }
  }
}
```

> **CLI lifecycle:** v0.6 persists explicit `sessionId` state after each mutation. Independent ephemeral CLI calls and daemon restarts can continue safely; keep-alive is now only a performance optimization. Omitting `sessionId` still uses deprecated process-local legacy state for v0.5 compatibility.

### Use

Create a session once, then carry its ID and returned revision:

```text
session(create) → {sessionId, revision: 0}
think(sessionId, expectedRevision: 0, ...) → {revision: 1}
think(sessionId, expectedRevision: 1, ...) → {revision: 2}
reflect(sessionId, ...) → reads revision 2 from disk
```

7 tools available:

| Tool | Purpose |
|------|---------|
| **session** | Create/list/get/reset/fork/delete isolated reasoning sessions |
| **think** | Record a reasoning step with quality rating and stage navigation |
| **reflect** | Analyze thought chain — patterns, gaps, quality trends, or export |
| **branch** | List, compare, and merge reasoning branches |
| **checkpoint** | Save/restore reasoning state (including stage flow) |
| **strategize** | Switch reasoning strategies with stage flow guidance |
| **memory** | Cross-session knowledge graph (store, query, connect) |

## Tools

### `session`

Native session operations:

| Operation | Main parameters | Effect |
|-----------|-----------------|--------|
| `create` | optional `name`, `projectNamespace` | Create UUID session at revision 0 |
| `get` | `sessionId` | Read summary and current revision |
| `list` | optional `projectNamespace` | List persisted sessions |
| `reset` | `sessionId`, optional `expectedRevision` | Clear state and increment revision |
| `fork` | `sessionId`, optional `name` | Copy live state into a new revision-0 session |
| `delete` | `sessionId`, optional `expectedRevision` | Delete one session |

All state-changing session-aware tools accept `expectedRevision`. A stale value returns an explicit revision conflict instead of silently overwriting another agent's work.

### `think`

Enhanced drop-in replacement for `sequentialthinking`. Records a thought step with structured metadata and stage-guided navigation.

| Parameter | Type | Required | Description |
|-----------|------|:---:|-------------|
| `sessionId` | UUID | recommended | Persisted session; omission uses deprecated legacy state |
| `expectedRevision` | integer | — | Reject stale mutation instead of overwriting |
| `thought` | string | ✅ | Your current thinking step |
| `thoughtNumber` | number | ✅ | Current position (1-indexed) |
| `totalThoughts` | number | ✅ | Estimated total (adjustable) |
| `nextThoughtNeeded` | boolean | ✅ | Continue thinking? |
| `reasoningQuality` | enum | 💡 | `"high"`, `"medium"`, `"low"` — enables meta-cognition |
| `stage` | string | — | Current stage in strategy flow |
| `meta_thought` | string | — | Uncertainty/doubt about your own reasoning |
| `confidence` | number | — | 0–1 confidence in this step |
| `tags` | string[] | — | Semantic labels |
| `assumptions` | string[] | — | Explicit assumptions |
| `evidence` | string[] | — | Supporting evidence |
| `isRevision` | boolean | — | Revises previous thinking? |
| `revisesThought` | number | — | Which thought to revise |
| `branchFromThought` | number | — | Branch point |
| `branchId` | string | — | Branch identifier |
| `strategy` | string | — | Set active strategy |

💡 `reasoningQuality` is recommended on every step — it powers meta-cognitive analysis in `reflect`.

**Output includes:** `sessionId`, committed `revision`, thought metadata, active feedback, stage navigation, and session-scoped auto-checkpoint status.

### `reflect`

Analyzes the thought chain. The key differentiator — this tool **reads** thought content.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `sessionId` | UUID | legacy if omitted | Session to read |
| `focus` | enum | `"all"` | See modes below |
| `format` | enum | `"json"` | `"json"`, `"markdown"`, `"mermaid"` |

**Focus modes:**

| Mode | What it does |
|------|-------------|
| `all` | Full analysis — includes metaCognition if quality data exists |
| `progress` | How far along and what's been covered |
| `contradictions` | Find conflicting thoughts (negation pattern detection) |
| `gaps` | Missing assumptions, evidence, branches |
| `patterns` | Detect circular reasoning (Jaccard similarity > 60%) |
| `meta-cognition` | Quality distribution, trends, and weak spots |

**Export formats:**

| Format | Use case |
|--------|---------|
| `json` | Structured data for programmatic use (default) |
| `markdown` | Human-readable report with full thought chain, analysis, and suggestions |
| `mermaid` | Flowchart diagram — paste into any Mermaid renderer to visualize branches and quality |

### `branch`

Manage alternative reasoning paths.

| Parameter | Type | Required | Description |
|-----------|------|:---:|-------------|
| `sessionId` | UUID | legacy if omitted | Session containing branches |
| `expectedRevision` | integer | merge | Conflict protection for merge |
| `operation` | enum | ✅ | `"list"`, `"compare"`, `"merge"` |
| `branchA` | string | compare/merge | First branch ID |
| `branchB` | string | compare/merge | Second branch ID |
| `mergeConclusion` | string | merge | Your synthesis |
| `winningBranch` | string | merge | Which of branchA/branchB won |
| `rationale` | string | merge | Why it won |

> Create branches via `think` with `branchFromThought` + `branchId`.

### `checkpoint`

Save and restore reasoning state, including stage flow position.

| Parameter | Type | Required | Description |
|-----------|------|:---:|-------------|
| `sessionId` | UUID | recommended | Session checkpoint namespace |
| `expectedRevision` | integer | load/import | Conflict protection |
| `operation` | enum | ✅ | `"save"`, `"load"`, `"list"`, `"delete"`, `"fork"`, `"import-legacy"` |
| `name` | string | except list | Checkpoint name |
| `newSessionName` | string | fork | Optional fork name |

Explicit-session checkpoints are stored under `.deep-think/sessions/session-<uuid>/`. Restore retains the target session ID and increments its revision; fork creates a new revision-0 session. `import-legacy` is the explicit migration path for v0.5 global checkpoints. Auto-checkpoints are written only after the session revision commits.

### `strategize`

Switch reasoning strategies with stage flow navigation.

| Parameter | Type | Required | Description |
|-----------|------|:---:|-------------|
| `sessionId` | UUID | get/set | Session strategy state |
| `expectedRevision` | integer | set | Conflict protection |
| `operation` | enum | ✅ | `"set"`, `"get"`, `"list"` |
| `strategy` | string | set | Strategy name |

When you `set` a strategy, the response includes the full stage flow: stages, allowed transitions, and descriptions for each stage.

**Built-in strategies:**

| Strategy | Stages | When to use |
|----------|:---:|-------------|
| `first-principles` | 7 | Decompose from ground truth |
| `red-team` | 6 | Attack your own conclusions |
| `convergent` | 6 | Narrow options to a decision |
| `divergent` | 6 | Brainstorm without judgment |
| `root-cause` | 6 | Debug and investigate |
| `decision-matrix` | 7 | Weighted criteria comparison |

Each strategy defines a **stage flow state machine** — a sequence of stages with valid transitions. The `think` tool guides you through stages and prevents invalid jumps.

### `memory`

Cognitive knowledge graph for cross-session knowledge accumulation. Disabled by default — enable in `.deep-think.json`.

| Parameter | Type | Required | Description |
|-----------|------|:---:|-------------|
| `operation` | enum | ✅ | `"store"`, `"query"`, `"connect"`, `"list-libraries"`, `"switch-library"` |
| `content` | string | store | Content to store |
| `query` | string | query | Search query |
| `type` | enum | store | `"thought"`, `"hypothesis"`, `"evidence"`, `"conclusion"` |
| `tags` | string[] | — | Tags for retrieval |
| `sourceId` | string | connect | Source node ID |
| `targetId` | string | connect | Target node ID |
| `relation` | enum | connect | `"supports"`, `"contradicts"`, `"refines"`, `"depends-on"`, `"generalizes"`, `"exemplifies"` |
| `library` | string | store/query/connect | Explicit library; omission uses configured default |

**How it works:**
- **Store** key conclusions, hypotheses, evidence as nodes
- **Query** by natural language — Unicode-aware term-frequency cosine ranking
- **Connect** nodes with typed relationships to build a knowledge graph
- **Multi-library** — explicit per-call isolation; each mutation locks, reloads latest state, and writes revision+1
- **switch-library** — deprecated process-local fallback only; do not use it for concurrent callers

## Stage Flow

When a strategy is active, the `think` tool provides stage-aware guidance:

```
User: strategize → set "first-principles"
       ↓
   think(stage="identify_problem") → nextValidStages: ["list_assumptions"]
       ↓
   think(stage="list_assumptions") → nextValidStages: ["challenge_assumptions"]
       ↓
   think(stage="challenge_assumptions") → nextValidStages: ["find_fundamentals", "list_assumptions"]
       ↓                                                          ↑ (can loop back)
      ...
```

The stage flow acts as a navigation engine and validates transitions before a thought is stored. Unknown strategies, unknown stages, and invalid jumps return an error without mutating the thought chain.

## Meta-Cognition

When thoughts include `reasoningQuality`, `reflect` provides structured meta-cognitive analysis:

```json
{
  "metaCognition": {
    "assessed": 8,
    "total": 10,
    "distribution": { "high": 5, "medium": 2, "low": 1 },
    "trend": "declining",
    "weakSpots": [7]
  }
}
```

The optional `meta_thought` field in `think` lets you express uncertainty ("I'm not sure this decomposition is complete..."), which the analyzer detects and surfaces.

## Per-Repo Configuration

Create `.deep-think.json` in your repo root. Relative persistence and memory directories are resolved from the directory containing this config file, not from the MCP process working directory. Invalid types, ranges, unknown fields, or paths escaping the config root fail startup with a field-level error.

```json
{
  "$schema": "https://unpkg.com/mcp-deep-think/schema.json",
  "project": {
    "name": "my-api",
    "type": "backend",
    "language": "typescript"
  },
  "thinking": {
    "defaultStrategy": "first-principles",
    "maxThoughts": 20,
    "autoCheckpointEvery": 5
  },
  "practices": {
    "rules": [
      "Always consider backwards compatibility",
      "Database migrations must be reversible"
    ],
    "antiPatterns": [
      "Never store secrets in config files",
      "Avoid N+1 queries"
    ]
  },
  "strategies": {
    "custom": [
      {
        "name": "api-design",
        "description": "For designing new API endpoints",
        "steps": [
          "Define the resource",
          "Choose HTTP methods",
          "Design request/response schemas",
          "Plan error responses"
        ],
        "checkpoints": ["after schema design"]
      }
    ]
  },
  "memory": {
    "enabled": true,
    "autoStore": false,
    "autoRecall": false,
    "maxNodes": 1000,
    "directory": ".deep-think/memory"
  },
  "persistence": {
    "directory": ".deep-think/sessions",
    "stateDirectory": ".deep-think/state",
    "maxCheckpoints": 10,
    "autoSave": true,
    "lockTimeoutMs": 5000,
    "staleLockMs": 30000
  }
}
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `MCP_DEEP_THINK_CONFIG` | `.deep-think.json` in CWD | Explicit config path; relative data directories use this file's parent directory |

## Development

```bash
git clone https://github.com/trulliandloeb/mcp-deep-think.git
cd mcp-deep-think
npm install
npm test          # Run tests
npm run build     # Build TypeScript
npm run dev       # Watch mode
npm run clean     # Remove dist/, node_modules/, and compiled binaries
```

## Credits

- Original: [bis-code/mcp-deep-think](https://github.com/bis-code/mcp-deep-think) by Ioan-Sorin Baicoianu
- Enhancements inspired by analysis of 6 thinking MCP projects: [sequentialthinking](https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking), [mcp-think-tool](https://github.com/DannyMac180/mcp-think-tool), [deepthinking-mcp](https://github.com/danielsimonjr/deepthinking-mcp), [advanced-reasoning-mcp](https://github.com/angrysky56/advanced-reasoning-mcp), [think-strategies](https://github.com/aaronsb/think-strategies)

## License

MIT
