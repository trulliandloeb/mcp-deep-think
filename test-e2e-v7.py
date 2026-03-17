#!/usr/bin/env python3
"""
E2E v7: Sprint 3 — Markdown + Mermaid Export (+ Sprint 1/2 regression)
  Part A: Scripted integration (9 scenarios, no LLM)
    S1-S7: Sprint 2 regression
    S8: Markdown export
    S9: Mermaid export
  Part B: Claude-driven (4 scenarios)
    Q7-Q9: Sprint 2 regression
    Q10: Export workflow (markdown + mermaid)

Usage:
  python test-e2e-v7.py              # Part A only (~15s)
  python test-e2e-v7.py --claude     # Part A + Part B (~6min)
"""
import subprocess, json, sys, os, time, threading, datetime, select, re
import http.client, urllib.parse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
WORK_DIR = "/tmp/mcp-deep-think-e2e-v7"

# --- Config ---
ANTHROPIC_BASE = "https://aicore-llm-proxy.internal.cfapps.eu12.hana.ondemand.com/anthropic"
with open(os.path.expanduser("~/.nanobot/config.json")) as f:
    ANTHROPIC_KEY = json.load(f)["providers"]["anthropic"]["apiKey"]
MODEL = "claude-sonnet-4-20250514"
MAX_TURNS = 20
MAX_TOKENS = 4096


# ============================================================================
# MCP Client
# ============================================================================
class MCPClient:
    def __init__(self, server_dir, cwd=None, env_extra=None):
        env = {**os.environ}
        if env_extra:
            env.update(env_extra)
        self.cwd = cwd or WORK_DIR
        os.makedirs(self.cwd, exist_ok=True)
        self.proc = subprocess.Popen(
            ["node", f"{server_dir}/dist/index.js"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=self.cwd, env=env)
        self._stderr_buf = []
        threading.Thread(target=self._drain_stderr, daemon=True).start()
        time.sleep(0.4)
        self._id = 0
        self._init()

    def _drain_stderr(self):
        for line in self.proc.stderr:
            self._stderr_buf.append(line.decode().strip())

    def _next_id(self):
        self._id += 1
        return self._id

    def _send(self, obj):
        self.proc.stdin.write((json.dumps(obj) + "\n").encode())
        self.proc.stdin.flush()

    def _read(self, timeout=15):
        ready, _, _ = select.select([self.proc.stdout], [], [], timeout)
        if not ready:
            raise TimeoutError("MCP read timeout")
        line = self.proc.stdout.readline()
        if not line:
            raise EOFError("MCP process closed")
        return json.loads(line)

    def _init(self):
        self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "initialize",
                     "params": {"protocolVersion": "2025-03-26", "capabilities": {},
                                "clientInfo": {"name": "e2e-v7", "version": "1"}}})
        r = self._read()
        self.server_info = r.get("result", {}).get("serverInfo", {})
        self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        time.sleep(0.2)

    def list_tools(self):
        self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "tools/list"})
        return self._read()["result"]["tools"]

    def call(self, name, args):
        self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "tools/call",
                     "params": {"name": name, "arguments": args}})
        result = self._read(timeout=15)
        if "error" in result:
            raise Exception(f"MCP error: {result['error']}")
        return result["result"]

    def call_json(self, name, args):
        result = self.call(name, args)
        text = result["content"][0]["text"] if result.get("content") else "{}"
        return json.loads(text)

    def call_text(self, name, args):
        """Return raw text (for markdown/mermaid)."""
        result = self.call(name, args)
        return result["content"][0]["text"] if result.get("content") else ""

    def close(self):
        try:
            self.proc.terminate()
            self.proc.wait(timeout=3)
        except:
            self.proc.kill()


# ============================================================================
# Test Result Helper
# ============================================================================
class TestResult:
    def __init__(self, name):
        self.name = name
        self.checks = []

    def check(self, label, condition, detail=""):
        self.checks.append((label, bool(condition), detail))
        mark = "✅" if condition else "❌"
        print(f"    {mark} {label}" + (f"  ({detail})" if detail else ""))

    @property
    def passed(self):
        return all(ok for _, ok, _ in self.checks)

    @property
    def summary(self):
        p = sum(1 for _, ok, _ in self.checks if ok)
        return f"{p}/{len(self.checks)}"


def fresh_workdir():
    d = os.path.join(WORK_DIR, f"run-{time.time_ns()}")
    os.makedirs(d, exist_ok=True)
    return d


# ============================================================================
# Part A: Scripted Integration Tests
# ============================================================================

# --- S1-S7: Sprint 2 regression (unchanged from v6) ---

def s1_memory_store_query(mcp):
    t = TestResult("S1: memory store + query (TF-IDF ranking)")
    print(f"\n  ── {t.name} ──")
    n1 = mcp.call_json("memory", {"operation": "store", "content": "Redis supports sorted sets, hashes, streams and pub/sub messaging", "type": "evidence", "tags": ["redis", "data-structures", "messaging"]})
    t.check("store #1 returns ID", n1.get("stored", {}).get("id", "").startswith("mem_"))
    t.check("store #1 totalNodes=1", n1.get("totalNodes") == 1)
    n2 = mcp.call_json("memory", {"operation": "store", "content": "Memcached is a simple key-value cache with multi-threading support", "type": "evidence", "tags": ["memcached", "caching", "performance"]})
    t.check("store #2 totalNodes=2", n2.get("totalNodes") == 2)
    n3 = mcp.call_json("memory", {"operation": "store", "content": "React Server Components enable server-side rendering with streaming", "type": "thought", "tags": ["react", "ssr", "frontend"]})
    t.check("store #3 totalNodes=3", n3.get("totalNodes") == 3)
    n4 = mcp.call_json("memory", {"operation": "store", "content": "Redis cluster provides horizontal scaling via hash slot sharding", "type": "conclusion", "tags": ["redis", "scaling", "distributed"], "sourceThought": 5})
    t.check("store #4 with sourceThought", n4.get("stored", {}).get("id") is not None)
    q1 = mcp.call_json("memory", {"operation": "query", "query": "Redis data structures and scaling", "limit": 3})
    results = q1.get("results", [])
    t.check("query returns results", len(results) > 0, f"got {len(results)}")
    t.check("query searched all 4 nodes", q1.get("totalSearched") == 4)
    top_ids = [r["id"] for r in results[:2]]
    redis_ids = [n1["stored"]["id"], n4["stored"]["id"]]
    t.check("top 2 results are Redis nodes", all(rid in top_ids for rid in redis_ids), f"top2={top_ids}, redis={redis_ids}")
    react_id = n3["stored"]["id"]
    t.check("React node not in top 2", react_id not in top_ids)
    q2 = mcp.call_json("memory", {"operation": "query", "query": "React server rendering streaming"})
    r2 = q2.get("results", [])
    t.check("React query: top is React", len(r2) > 0 and r2[0]["id"] == react_id)
    n4_in = [r for r in results if r["id"] == n4["stored"]["id"]]
    t.check("sourceThought preserved", n4_in and n4_in[0].get("sourceThought") == 5)
    return t

def s2_memory_connect_graph(mcp):
    t = TestResult("S2: memory connect + graph traversal")
    print(f"\n  ── {t.name} ──")
    hyp = mcp.call_json("memory", {"operation": "store", "content": "Redis is better for complex caching needs", "type": "hypothesis", "tags": ["redis"]})
    ev1 = mcp.call_json("memory", {"operation": "store", "content": "Redis sorted sets enable real-time leaderboards", "type": "evidence", "tags": ["redis", "leaderboard"]})
    ev2 = mcp.call_json("memory", {"operation": "store", "content": "Redis pub/sub handles 1M+ msg/sec", "type": "evidence", "tags": ["redis", "pubsub"]})
    contra = mcp.call_json("memory", {"operation": "store", "content": "Redis is single-threaded, may bottleneck on CPU", "type": "evidence", "tags": ["redis", "limitation"]})
    hyp_id, ev1_id, ev2_id, contra_id = hyp["stored"]["id"], ev1["stored"]["id"], ev2["stored"]["id"], contra["stored"]["id"]
    c1 = mcp.call_json("memory", {"operation": "connect", "sourceId": ev1_id, "targetId": hyp_id, "relation": "supports"})
    t.check("connect ev1→hyp", c1.get("connected") is True)
    t.check("shows connection", len(c1.get("sourceConnections", [])) == 1)
    c2 = mcp.call_json("memory", {"operation": "connect", "sourceId": ev2_id, "targetId": hyp_id, "relation": "supports"})
    t.check("connect ev2→hyp", c2.get("connected") is True)
    c3 = mcp.call_json("memory", {"operation": "connect", "sourceId": contra_id, "targetId": hyp_id, "relation": "contradicts"})
    t.check("connect contra→hyp", c3.get("connected") is True)
    c4 = mcp.call_json("memory", {"operation": "connect", "sourceId": ev1_id, "targetId": hyp_id, "relation": "supports"})
    t.check("duplicate rejected", c4.get("error") is not None)
    c5 = mcp.call_json("memory", {"operation": "connect", "sourceId": "nonexistent", "targetId": hyp_id, "relation": "supports"})
    t.check("invalid sourceId error", c5.get("error") is not None)
    stats = mcp.call_json("memory", {"operation": "list-libraries"})
    s = stats.get("activeStats", {})
    t.check("4 nodes", s.get("nodeCount") == 4)
    t.check("3 connections", s.get("connectionCount") == 3)
    t.check("byType correct", s.get("byType", {}).get("hypothesis") == 1 and s.get("byType", {}).get("evidence") == 3)
    return t

def s3_memory_multi_library(mcp):
    t = TestResult("S3: memory multi-library isolation")
    print(f"\n  ── {t.name} ──")
    mcp.call_json("memory", {"operation": "store", "content": "Default library node A", "type": "thought", "tags": ["default"]})
    mcp.call_json("memory", {"operation": "store", "content": "Default library node B", "type": "evidence", "tags": ["default"]})
    libs1 = mcp.call_json("memory", {"operation": "list-libraries"})
    t.check("default has 2 nodes", libs1.get("activeStats", {}).get("nodeCount") == 2)
    sw = mcp.call_json("memory", {"operation": "switch-library", "library": "project-x"})
    t.check("switch to project-x", sw.get("current") == "project-x")
    t.check("project-x empty", sw.get("nodeCount") == 0)
    mcp.call_json("memory", {"operation": "store", "content": "Project X knowledge", "type": "hypothesis", "tags": ["project-x"]})
    q = mcp.call_json("memory", {"operation": "query", "query": "Default library"})
    t.check("no cross-library leak", len(q.get("results", [])) == 0)
    libs2 = mcp.call_json("memory", {"operation": "list-libraries"})
    t.check("both libraries listed", "default" in libs2.get("libraries", []) and "project-x" in libs2.get("libraries", []))
    t.check("active is project-x", libs2.get("activeLibrary") == "project-x")
    sw2 = mcp.call_json("memory", {"operation": "switch-library", "library": "default"})
    t.check("switch back: 2 nodes", sw2.get("nodeCount") == 2)
    return t

def s4_meta_thought_uncertainty(mcp):
    t = TestResult("S4: meta_thought uncertainty detection")
    print(f"\n  ── {t.name} ──")
    thoughts = [
        {"thought": "Connection pool exhaustion likely", "meta_thought": "Fairly confident", "reasoningQuality": "high"},
        {"thought": "DNS resolution issue", "meta_thought": "I'm unsure — speculation based on limited evidence", "reasoningQuality": "medium"},
        {"thought": "Thread deadlock factor", "meta_thought": "A guess based on assumption. Might be biased by past experience.", "reasoningQuality": "low"},
        {"thought": "Connection pool most probable", "meta_thought": "Might be overlooking network issues", "reasoningQuality": "high"},
        {"thought": "Conclusion: pool leak + DNS", "meta_thought": None, "reasoningQuality": "medium"},
    ]
    for i, th in enumerate(thoughts):
        args = {"thought": th["thought"], "thoughtNumber": i+1, "totalThoughts": 5, "nextThoughtNeeded": i < 4, "reasoningQuality": th["reasoningQuality"]}
        if th["meta_thought"]: args["meta_thought"] = th["meta_thought"]
        mcp.call_json("think", args)
    r = mcp.call_json("reflect", {"focus": "meta-cognition"})
    mc = r.get("metaCognition")
    sugg_text = " ".join(r.get("suggestions", [])).lower()
    t.check("metaCognition exists", mc is not None)
    t.check("assessed=5", mc and mc.get("assessed") == 5)
    t.check("detects uncertainty", "uncertainty" in sugg_text or "meta-thought" in sugg_text)
    t.check("#2 flagged (unsure)", "#2" in sugg_text)
    t.check("#3 flagged (guess/bias)", "#3" in sugg_text)
    t.check("#4 flagged (overlooking)", "#4" in sugg_text)
    meta_sugg = [s for s in r.get("suggestions", []) if "meta-thought" in s.lower() and "uncertainty" in s.lower()]
    t.check("#5 not in meta flags", not meta_sugg or "#5" not in meta_sugg[0])
    t.check("reports 4/5 meta_thought", any("4/5" in s for s in r.get("suggestions", [])) or any("4" in s and "5" in s and "meta" in s.lower() for s in r.get("suggestions", [])))
    return t

def s5_rq_meta_combined(mcp):
    t = TestResult("S5: rQ + meta_thought combined analysis")
    print(f"\n  ── {t.name} ──")
    for i, (text, rq, mt) in enumerate([
        ("Solid first analysis", "high", None),
        ("Good evidence base", "high", "Strong foundation"),
        ("Less certain territory", "medium", "Might be biased"),
        ("Weak hypothesis", "low", "Pure guesswork, assuming too much"),
    ]):
        args = {"thought": text, "thoughtNumber": i+1, "totalThoughts": 4, "nextThoughtNeeded": i < 3, "reasoningQuality": rq}
        if mt: args["meta_thought"] = mt
        mcp.call_json("think", args)
    r = mcp.call_json("reflect", {"focus": "all"})
    mc = r.get("metaCognition")
    t.check("metaCognition present", mc is not None)
    if mc:
        t.check("distribution correct", mc.get("distribution") == {"high": 2, "medium": 1, "low": 1})
        t.check("trend declining", mc.get("trend") == "declining")
        t.check("weakSpots has #4", 4 in mc.get("weakSpots", []))
    sugg_text = " ".join(r.get("suggestions", [])).lower()
    t.check("mentions declining", "declining" in sugg_text or "📉" in sugg_text)
    t.check("mentions uncertainty", "uncertainty" in sugg_text or "meta-thought" in sugg_text)
    t.check("summary non-empty", isinstance(r.get("summary"), str) and len(r["summary"]) > 10)
    t.check("totalThoughts=4", r.get("progress", {}).get("totalThoughts") == 4)
    return t

def s6_memory_disabled(mcp_disabled):
    t = TestResult("S6: memory disabled → graceful error")
    print(f"\n  ── {t.name} ──")
    r = mcp_disabled.call_json("memory", {"operation": "store", "content": "Fail", "type": "thought"})
    t.check("store error", r.get("error") is not None)
    t.check("mentions disabled", "disabled" in r.get("error", "").lower() or "enabled" in r.get("error", "").lower())
    r2 = mcp_disabled.call_json("memory", {"operation": "query", "query": "anything"})
    t.check("query error", r2.get("error") is not None)
    return t

def s7_memory_persistence(cwd):
    t = TestResult("S7: memory persistence across restart")
    print(f"\n  ── {t.name} ──")
    mcp1 = MCPClient(BASE_DIR, cwd=cwd)
    n = mcp1.call_json("memory", {"operation": "store", "content": "Persistent knowledge survives restarts", "type": "conclusion", "tags": ["persistence"]})
    stored_id = n["stored"]["id"]
    t.check("session 1: stored", stored_id.startswith("mem_"))
    mcp1.close()
    mcp2 = MCPClient(BASE_DIR, cwd=cwd)
    q = mcp2.call_json("memory", {"operation": "query", "query": "persistent knowledge restarts"})
    results = q.get("results", [])
    t.check("session 2: found", len(results) > 0 and results[0]["id"] == stored_id)
    t.check("session 2: content", results[0].get("content", "").startswith("Persistent") if results else False)
    mcp2.close()
    return t


# --- S8-S9: Sprint 3 NEW — Export ---

def s8_markdown_export(mcp):
    """Markdown export with full content verification."""
    t = TestResult("S8: Markdown export")
    print(f"\n  ── {t.name} ──")

    # Set strategy
    mcp.call_json("strategize", {"operation": "set", "strategy": "first-principles"})

    # Think 4 steps with varied rQ + meta_thought + branch
    mcp.call_json("think", {"thought": "Define the core problem: API latency exceeding SLA",
                            "thoughtNumber": 1, "totalThoughts": 4, "nextThoughtNeeded": True,
                            "reasoningQuality": "high", "meta_thought": "Clear problem statement",
                            "stage": "decompose", "tags": ["latency", "sla"], "confidence": 0.9})
    mcp.call_json("think", {"thought": "Database queries are the bottleneck — N+1 problem detected",
                            "thoughtNumber": 2, "totalThoughts": 4, "nextThoughtNeeded": True,
                            "reasoningQuality": "high", "tags": ["database", "n+1"], "confidence": 0.85})
    mcp.call_json("think", {"thought": "Maybe it's network latency between services, not DB",
                            "thoughtNumber": 3, "totalThoughts": 4, "nextThoughtNeeded": True,
                            "reasoningQuality": "low",
                            "meta_thought": "This is a guess — I might be overlooking the DB evidence",
                            "confidence": 0.4})
    mcp.call_json("think", {"thought": "Conclusion: DB is primary cause, network is secondary factor",
                            "thoughtNumber": 4, "totalThoughts": 4, "nextThoughtNeeded": False,
                            "reasoningQuality": "high", "confidence": 0.88})

    # Export markdown
    md = mcp.call_text("reflect", {"focus": "all", "format": "markdown"})

    t.check("starts with # Deep Think Report", md.startswith("# Deep Think Report"))
    t.check("has strategy name", "first-principles" in md)
    t.check("has ## Summary", "## Summary" in md)
    t.check("has ## Thought Chain", "## Thought Chain" in md)
    t.check("has ### Step 1", "### Step 1" in md)
    t.check("has ### Step 4", "### Step 4" in md)
    t.check("has rQ badges", "(rQ: high ✅)" in md and "(rQ: low ❌)" in md)
    t.check("has meta_thought", "meta\\_thought:" in md or "meta_thought:" in md)
    t.check("has ## Analysis", "## Analysis" in md)
    t.check("has Meta-Cognition section", "Meta-Cognition" in md)
    t.check("has ## Suggestions", "## Suggestions" in md)
    t.check("has Progress table", "Total thoughts" in md and "| 4 |" in md)
    t.check("thought content present", "API latency" in md and "N+1 problem" in md)
    t.check("step 3 thought present", "network latency" in md)

    # Verify format=json still works (backward compat)
    r_json = mcp.call_json("reflect", {"focus": "all", "format": "json"})
    t.check("format=json still returns dict", isinstance(r_json, dict) and "summary" in r_json)

    # Verify default (no format) still returns JSON
    r_default = mcp.call_json("reflect", {"focus": "all"})
    t.check("default format returns dict", isinstance(r_default, dict) and "summary" in r_default)

    return t


def s9_mermaid_export(mcp):
    """Mermaid flowchart with branches, revisions, and rQ styling."""
    t = TestResult("S9: Mermaid export")
    print(f"\n  ── {t.name} ──")

    # Think 3 steps
    mcp.call_json("think", {"thought": "Step one: identify requirements",
                            "thoughtNumber": 1, "totalThoughts": 3, "nextThoughtNeeded": True,
                            "reasoningQuality": "high"})
    mcp.call_json("think", {"thought": "Step two: evaluate <options> & \"alternatives\"",
                            "thoughtNumber": 2, "totalThoughts": 3, "nextThoughtNeeded": True,
                            "reasoningQuality": "medium"})
    mcp.call_json("think", {"thought": "Step three: final decision",
                            "thoughtNumber": 3, "totalThoughts": 3, "nextThoughtNeeded": False,
                            "reasoningQuality": "low"})

    # Export mermaid
    mm = mcp.call_text("reflect", {"focus": "all", "format": "mermaid"})

    t.check("starts with flowchart TD", mm.startswith("flowchart TD"))
    t.check("has T1 node", "T1[" in mm or 'T1["' in mm)
    t.check("has T2 node", "T2[" in mm or 'T2["' in mm)
    t.check("has T3 node", "T3[" in mm or 'T3["' in mm)
    t.check("has T1 → T2 edge", "T1 --> T2" in mm)
    t.check("has T2 → T3 edge", "T2 --> T3" in mm)
    t.check("has ✅ badge (high rQ)", "✅" in mm)
    t.check("has ❌ badge (low rQ)", "❌" in mm)
    t.check("has ⚠️ badge (medium rQ)", "⚠️" in mm)

    # Style lines for rQ coloring
    t.check("has green style (high)", "fill:#efe" in mm)
    t.check("has red style (low)", "fill:#fee" in mm)

    # Special char escaping — step 2 has <options> and "alternatives"
    t.check("< escaped to &lt;", "&lt;" in mm)
    t.check("> escaped to &gt;", "&gt;" in mm)
    t.check("no raw < in labels", mm.count("<") == 0 or all("<" not in line for line in mm.split("\n") if '["' in line))

    # Node count
    node_lines = [l for l in mm.split("\n") if re.match(r'\s+T\d+\[', l)]
    t.check("exactly 3 nodes", len(node_lines) == 3, f"got {len(node_lines)}")

    return t


def run_part_a():
    print("\n" + "=" * 60)
    print("  PART A: Scripted Integration Tests (Sprint 1-3)")
    print("=" * 60)

    results = []

    # S1-S5: each gets fresh workdir + server
    for fn in [s1_memory_store_query, s2_memory_connect_graph,
               s3_memory_multi_library, s4_meta_thought_uncertainty,
               s5_rq_meta_combined, s8_markdown_export, s9_mermaid_export]:
        cwd = fresh_workdir()
        mcp = MCPClient(BASE_DIR, cwd=cwd)
        try:
            results.append(fn(mcp))
        except Exception as e:
            print(f"    💥 EXCEPTION: {e}")
            import traceback; traceback.print_exc()
            r = TestResult(fn.__name__)
            r.check("completed", False, str(e))
            results.append(r)
        finally:
            mcp.close()

    # S6: memory disabled
    cwd6 = fresh_workdir()
    with open(os.path.join(cwd6, ".deep-think.json"), "w") as f:
        json.dump({"memory": {"enabled": False, "library": "default", "autoStore": False, "autoRecall": False}}, f)
    mcp6 = MCPClient(BASE_DIR, cwd=cwd6)
    try:
        results.append(s6_memory_disabled(mcp6))
    except Exception as e:
        r = TestResult("S6"); r.check("completed", False, str(e)); results.append(r)
    finally:
        mcp6.close()

    # S7: persistence
    cwd7 = fresh_workdir()
    try:
        results.append(s7_memory_persistence(cwd7))
    except Exception as e:
        r = TestResult("S7"); r.check("completed", False, str(e)); results.append(r)

    return results


# ============================================================================
# Part B: Claude-Driven Scenarios
# ============================================================================

def api_call(messages, tools):
    url = urllib.parse.urlparse(ANTHROPIC_BASE)
    conn = http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=120)
    body = json.dumps({"model": MODEL, "max_tokens": MAX_TOKENS, "messages": messages, "tools": tools})
    conn.request("POST", url.path + "/v1/messages", body, {
        "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    resp = conn.getresponse()
    data = json.loads(resp.read())
    conn.close()
    if data.get("error"): raise Exception(f"API error: {data['error']}")
    return data

def mcp_to_anthropic_tools(mcp_tools):
    out = []
    for t in mcp_tools:
        schema = t.get("inputSchema", {"type": "object"})
        if "type" not in schema: schema["type"] = "object"
        out.append({"name": t["name"], "description": t.get("description", ""), "input_schema": schema})
    return out


CLAUDE_QUESTIONS = [
    {
        "id": "Q7-memory-augmented",
        "label": "Memory-augmented reasoning",
        "prompt": "你正在做技术选型：PostgreSQL vs MySQL。请：1) strategize 选策略 2) think 分析 PG 优势(2步,带rQ) 3) memory store 存发现 4) think 分析 MySQL(2步) 5) memory store 6) memory query \"database selection\" 7) memory connect 建关系 8) think 结论 9) reflect 总结",
        "expected_tools": ["strategize", "think", "memory", "reflect"],
        "assertions": {"memory_store": 2, "memory_query": True, "memory_connect": True, "rq_used": True},
    },
    {
        "id": "Q8-meta-thought",
        "label": "meta_thought chain",
        "prompt": "诊断 production bug：间歇性 500 错误，仅工作日 9-10 点。用 think 至少 5 步，每步带 reasoningQuality + meta_thought（坦诚评估确定度、偏见、假设）。rQ 要有波动。最后 reflect focus=\"meta-cognition\"。",
        "expected_tools": ["think", "reflect"],
        "assertions": {"meta_thought_used": 3, "rq_varied": True, "reflect_metacognition": True},
    },
    {
        "id": "Q9-full-sprint2",
        "label": "Full Sprint 2 integration",
        "prompt": "评估 monorepo 是否拆分。完整流程：strategize → think(4步,rQ+meta_thought) → memory store → memory query → checkpoint save → reflect meta-cognition → 结论",
        "expected_tools": ["strategize", "think", "memory", "checkpoint", "reflect"],
        "assertions": {"memory_store": 1, "memory_query": True, "checkpoint_save": True, "meta_thought_used": 2, "rq_used": True, "reflect_metacognition": True},
    },
    {
        "id": "Q10-export",
        "label": "Sprint 3: Markdown + Mermaid export",
        "prompt": """你正在分析"是否应该从 REST 迁移到 GraphQL"这个技术决策。

请按以下步骤操作：
1. 用 strategize 设置策略
2. 用 think 分析（至少 3 步），每步带 reasoningQuality
3. 用 reflect format="markdown" 导出 Markdown 报告
4. 用 reflect format="mermaid" 导出 Mermaid 流程图
5. 用 reflect（不带 format 或 format="json"）获取 JSON 结果，确认向后兼容

重点验证：reflect 的 format 参数在 markdown 和 mermaid 模式下正常工作。""",
        "expected_tools": ["strategize", "think", "reflect"],
        "assertions": {
            "reflect_markdown": True,
            "reflect_mermaid": True,
            "reflect_json": True,
            "rq_used": True,
        },
    },
]


def run_claude_question(question):
    cwd = fresh_workdir()
    mcp = MCPClient(BASE_DIR, cwd=cwd)
    tools = mcp.list_tools()
    a_tools = mcp_to_anthropic_tools(tools)

    messages = [{"role": "user", "content": question["prompt"]}]
    trace = []
    final_text = ""
    turn = 0
    t0 = time.time()

    while turn < MAX_TURNS:
        turn += 1
        resp = api_call(messages, a_tools)
        content = resp.get("content", [])
        messages.append({"role": "assistant", "content": content})

        tool_calls = [b for b in content if b["type"] == "tool_use"]
        text_parts = [b["text"] for b in content if b.get("type") == "text"]
        if text_parts:
            final_text = "\n".join(text_parts)

        if not tool_calls:
            break

        tool_results = []
        for tc in tool_calls:
            try:
                result = mcp.call(tc["name"], tc["input"])
                resp_text = result["content"][0]["text"] if result.get("content") else "{}"
            except Exception as e:
                resp_text = json.dumps({"error": str(e)})

            try:
                resp_parsed = json.loads(resp_text)
            except:
                resp_parsed = {"_raw": resp_text[:500]}

            trace.append({
                "turn": turn, "tool": tc["name"],
                "args": tc["input"], "response": resp_parsed,
            })
            tool_results.append({
                "type": "tool_result", "tool_use_id": tc["id"], "content": resp_text,
            })

        messages.append({"role": "user", "content": tool_results})

    elapsed = time.time() - t0
    mcp.close()

    # Evaluate
    result = TestResult(f"Claude: {question['id']}")
    tool_names = [t["tool"] for t in trace]

    for expected in question.get("expected_tools", []):
        result.check(f"used {expected}", expected in tool_names, f"tools: {sorted(set(tool_names))}")

    asserts = question.get("assertions", {})

    if "memory_store" in asserts:
        stores = [t for t in trace if t["tool"] == "memory" and t["args"].get("operation") == "store"]
        result.check(f"memory store ≥ {asserts['memory_store']}", len(stores) >= asserts["memory_store"], f"got {len(stores)}")

    if asserts.get("memory_query"):
        queries = [t for t in trace if t["tool"] == "memory" and t["args"].get("operation") == "query"]
        result.check("memory query called", len(queries) > 0)

    if asserts.get("memory_connect"):
        connects = [t for t in trace if t["tool"] == "memory" and t["args"].get("operation") == "connect"]
        result.check("memory connect called", len(connects) > 0)

    if asserts.get("checkpoint_save"):
        saves = [t for t in trace if t["tool"] == "checkpoint" and t["args"].get("operation") == "save"]
        result.check("checkpoint save called", len(saves) > 0)

    if asserts.get("rq_used"):
        thinks = [t for t in trace if t["tool"] == "think"]
        rq_count = sum(1 for t in thinks if t["args"].get("reasoningQuality"))
        result.check("rQ used in ≥50% thinks", rq_count >= len(thinks) * 0.5, f"{rq_count}/{len(thinks)}")

    if "meta_thought_used" in asserts:
        thinks = [t for t in trace if t["tool"] == "think"]
        mt_count = sum(1 for t in thinks if t["args"].get("meta_thought"))
        result.check(f"meta_thought ≥ {asserts['meta_thought_used']}", mt_count >= asserts["meta_thought_used"], f"got {mt_count}")

    if asserts.get("rq_varied"):
        rq_vals = set(t["args"].get("reasoningQuality") for t in trace if t["tool"] == "think" and t["args"].get("reasoningQuality"))
        result.check("rQ varied", len(rq_vals) >= 2, f"values={rq_vals}")

    if asserts.get("reflect_metacognition"):
        mc_reflects = [t for t in trace if t["tool"] == "reflect" and t["args"].get("focus") in ("meta-cognition", "all")]
        result.check("reflect meta-cognition", len(mc_reflects) > 0)
        if mc_reflects:
            mc_data = mc_reflects[0].get("response", {}).get("metaCognition")
            result.check("metaCognition in response", mc_data is not None)

    # Sprint 3 specific assertions
    if asserts.get("reflect_markdown"):
        md_calls = [t for t in trace if t["tool"] == "reflect" and t["args"].get("format") == "markdown"]
        result.check("reflect format=markdown called", len(md_calls) > 0)
        if md_calls:
            raw = md_calls[0].get("response", {}).get("_raw", "")
            result.check("markdown has # Deep Think Report", "Deep Think Report" in raw)
            result.check("markdown has Thought Chain", "Thought Chain" in raw)

    if asserts.get("reflect_mermaid"):
        mm_calls = [t for t in trace if t["tool"] == "reflect" and t["args"].get("format") == "mermaid"]
        result.check("reflect format=mermaid called", len(mm_calls) > 0)
        if mm_calls:
            raw = mm_calls[0].get("response", {}).get("_raw", "")
            result.check("mermaid has flowchart TD", "flowchart TD" in raw)

    if asserts.get("reflect_json"):
        json_calls = [t for t in trace if t["tool"] == "reflect"
                      and (t["args"].get("format") in ("json", None) or "format" not in t["args"])]
        result.check("reflect json/default called", len(json_calls) > 0)
        if json_calls:
            resp = json_calls[0].get("response", {})
            result.check("json has summary", "summary" in resp or "_raw" not in resp)

    return {
        "test_result": result,
        "question_id": question["id"],
        "label": question["label"],
        "turns": turn,
        "elapsed": round(elapsed, 1),
        "trace": trace,
        "final_text": final_text[:600],
        "tool_counts": {name: tool_names.count(name) for name in sorted(set(tool_names))},
    }


def run_part_b():
    print("\n" + "=" * 60)
    print("  PART B: Claude-Driven Scenarios (Sprint 1-3)")
    print("=" * 60)

    results = []
    for q in CLAUDE_QUESTIONS:
        print(f"\n  ── {q['id']}: {q['label']} ──")
        print(f"    ▶ Running ({MODEL})...", flush=True)
        t0 = time.time()
        try:
            r = run_claude_question(q)
            elapsed = time.time() - t0
            print(f"    ⏱ {elapsed:.1f}s, {r['turns']} turns, tools: {r['tool_counts']}")
            results.append(r)
        except Exception as e:
            print(f"    💥 EXCEPTION: {e}")
            import traceback; traceback.print_exc()
    return results


# ============================================================================
# Report Generator
# ============================================================================
def generate_report(part_a, part_b, elapsed):
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    lines = [
        f"# E2E v7 — Sprint 3: Markdown + Mermaid Export",
        f"",
        f"**Date**: {now}",
        f"**Server**: mcp-deep-think v0.4.0",
        f"**Model** (Part B): {MODEL}",
        f"**Total time**: {elapsed:.0f}s",
        f"",
        f"---",
        f"",
    ]

    # Part A
    lines += ["## Part A: Scripted Integration Tests", "",
              "| # | Scenario | Checks | Result |",
              "|---|----------|--------|--------|"]
    for i, r in enumerate(part_a):
        status = "✅ PASS" if r.passed else "❌ FAIL"
        lines.append(f"| S{i+1} | {r.name} | {r.summary} | {status} |")

    lines += ["", "### Details", ""]
    for r in part_a:
        lines += [f"#### {r.name}", ""]
        for label, ok, detail in r.checks:
            mark = "✅" if ok else "❌"
            lines.append(f"- {mark} {label}" + (f" — {detail}" if detail else ""))
        lines.append("")

    # Part B
    if part_b:
        lines += ["---", "", "## Part B: Claude-Driven Scenarios", "",
                   f"**Model**: {MODEL}", "",
                   "| # | Scenario | Turns | Time | Tool Calls | Checks | Result |",
                   "|---|----------|-------|------|------------|--------|--------|"]
        for r in part_b:
            tr = r["test_result"]
            tc_str = ", ".join(f"{k}={v}" for k, v in r["tool_counts"].items())
            lines.append(f"| {r['question_id']} | {r['label']} | {r['turns']} | {r['elapsed']}s | {tc_str} | {tr.summary} | {'✅ PASS' if tr.passed else '❌ FAIL'} |")

        lines += ["", "### Details", ""]
        for r in part_b:
            tr = r["test_result"]
            lines += [f"#### {r['question_id']}: {r['label']}", "",
                      f"- **Turns**: {r['turns']}, **Time**: {r['elapsed']}s",
                      f"- **Tool calls**: {r['tool_counts']}", ""]
            for label, ok, detail in tr.checks:
                lines.append(f"- {'✅' if ok else '❌'} {label}" + (f" — {detail}" if detail else ""))
            lines.append("")

            lines += ["**Trace:**", "", "| Turn | Tool | Key Args |", "|------|------|----------|"]
            for t in r["trace"]:
                a = t["args"]
                if t["tool"] == "think":
                    parts = [f'#{a.get("thoughtNumber","?")}/{a.get("totalThoughts","?")}']
                    if a.get("reasoningQuality"): parts.append(f'rq={a["reasoningQuality"]}')
                    if a.get("meta_thought"): parts.append(f'mt="{a["meta_thought"][:40]}…"')
                    args_s = ", ".join(parts)
                elif t["tool"] == "memory":
                    op = a.get("operation", "?")
                    args_s = f'{op} [{a.get("type","?")}]' if op == "store" else f'{op} "{a.get("query","")[:30]}"' if op == "query" else op
                elif t["tool"] == "strategize":
                    args_s = f'{a.get("operation","?")} {a.get("strategy","")}'.strip()
                elif t["tool"] == "reflect":
                    args_s = f'focus={a.get("focus","all")}'
                    if a.get("format"): args_s += f', format={a["format"]}'
                elif t["tool"] == "checkpoint":
                    args_s = f'{a.get("operation","?")} {a.get("name","")}'.strip()
                else:
                    args_s = json.dumps(a, ensure_ascii=False)[:50]
                lines.append(f"| {t['turn']} | {t['tool']} | {args_s.replace('|','/')} |")
            lines.append("")

    # Summary
    all_tests = part_a + [r["test_result"] for r in part_b]
    total = len(all_tests)
    passed = sum(1 for t in all_tests if t.passed)
    total_checks = sum(len(t.checks) for t in all_tests)
    passed_checks = sum(sum(1 for _, ok, _ in t.checks if ok) for t in all_tests)

    lines += ["---", "", "## Overall Summary", "",
              f"- **Scenarios**: {passed}/{total} passed",
              f"- **Checks**: {passed_checks}/{total_checks} passed", ""]

    if passed < total:
        lines.append(f"**Failed**: {', '.join(t.name for t in all_tests if not t.passed)}")
        lines.append("")

    # Feature adoption table
    if part_b:
        q_ids = [r["question_id"] for r in part_b]
        lines += ["### Feature Adoption (Part B)", "",
                   "| Feature | " + " | ".join(q_ids) + " |",
                   "|---------" + "".join("|---" for _ in q_ids) + "|"]
        features = {
            "memory store": lambda t: any(x["tool"] == "memory" and x["args"].get("operation") == "store" for x in t),
            "memory query": lambda t: any(x["tool"] == "memory" and x["args"].get("operation") == "query" for x in t),
            "meta_thought": lambda t: any(x["tool"] == "think" and x["args"].get("meta_thought") for x in t),
            "reasoningQuality": lambda t: any(x["tool"] == "think" and x["args"].get("reasoningQuality") for x in t),
            "reflect meta-cog": lambda t: any(x["tool"] == "reflect" and x["args"].get("focus") in ("meta-cognition","all") for x in t),
            "**format=markdown**": lambda t: any(x["tool"] == "reflect" and x["args"].get("format") == "markdown" for x in t),
            "**format=mermaid**": lambda t: any(x["tool"] == "reflect" and x["args"].get("format") == "mermaid" for x in t),
        }
        for feat, check_fn in features.items():
            cells = ["✅" if check_fn(r["trace"]) else "—" for r in part_b]
            lines.append(f"| {feat} | " + " | ".join(cells) + " |")
        lines.append("")

    return "\n".join(lines)


# ============================================================================
# Main
# ============================================================================
def main():
    run_claude = "--claude" in sys.argv

    print("🧪 E2E v7 — Sprint 3: Markdown + Mermaid Export")
    print(f"   Part A: Scripted ({9} scenarios)")
    print(f"   Part B: Claude {'(4 scenarios)' if run_claude else '(skipped, use --claude)'}")
    print(f"   Time: {datetime.datetime.now().strftime('%Y-%m-%d %H:%M')}")

    t0 = time.time()
    part_a = run_part_a()

    part_b_results = []
    if run_claude:
        part_b_results = run_part_b()

    elapsed = time.time() - t0

    print("\n" + "=" * 60)
    print("  FINAL SUMMARY")
    print("=" * 60)

    all_tests = part_a + [r["test_result"] for r in part_b_results]
    total_checks = sum(len(t.checks) for t in all_tests)
    passed_checks = sum(sum(1 for _, ok, _ in t.checks if ok) for t in all_tests)

    for t in all_tests:
        print(f"  {'✅' if t.passed else '❌'} {t.name} ({t.summary})")
    print(f"\n  Total: {passed_checks}/{total_checks} checks, {len(all_tests)} scenarios")
    print(f"  Time: {elapsed:.1f}s")

    report = generate_report(part_a, part_b_results, elapsed)
    rp = os.path.join(BASE_DIR, "e2e-v7.md")
    with open(rp, "w") as f: f.write(report)
    print(f"\n  📄 Report → {rp}")

    raw = {
        "timestamp": datetime.datetime.now().isoformat(), "server_version": "0.4.0", "model": MODEL,
        "part_a": [{"name": r.name, "passed": r.passed, "summary": r.summary, "checks": r.checks} for r in part_a],
        "part_b": [{"question_id": r["question_id"], "label": r["label"], "turns": r["turns"],
                     "elapsed": r["elapsed"], "tool_counts": r["tool_counts"], "trace": r["trace"],
                     "final_text": r["final_text"], "passed": r["test_result"].passed,
                     "checks": r["test_result"].checks} for r in part_b_results],
    }
    rp2 = os.path.join(BASE_DIR, "e2e-v7-raw.json")
    with open(rp2, "w") as f: json.dump(raw, f, indent=2, ensure_ascii=False, default=str)
    print(f"  💾 Raw → {rp2}")

    sys.exit(0 if all(t.passed for t in all_tests) else 1)


if __name__ == "__main__":
    main()
