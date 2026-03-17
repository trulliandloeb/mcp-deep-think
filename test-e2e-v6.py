#!/usr/bin/env python3
"""
E2E v6: Sprint 2 — Cognitive Memory + meta_thought
  Part A: Scripted integration (7 scenarios, no LLM, deterministic)
  Part B: Claude-driven (3 scenarios, verify descriptions guide LLM)

Usage:
  python test-e2e-v6.py              # Part A only (~15s)
  python test-e2e-v6.py --claude     # Part A + Part B (~5min)
"""
import subprocess, json, sys, os, time, threading, datetime, select, shutil
import http.client, urllib.parse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
WORK_DIR = "/tmp/mcp-deep-think-e2e-v6"

# --- Config ---
ANTHROPIC_BASE = "https://aicore-llm-proxy.internal.cfapps.eu12.hana.ondemand.com/anthropic"
with open(os.path.expanduser("~/.nanobot/config.json")) as f:
    ANTHROPIC_KEY = json.load(f)["providers"]["anthropic"]["apiKey"]
MODEL = "claude-sonnet-4-20250514"
MAX_TURNS = 18
MAX_TOKENS = 4096


# ============================================================================
# MCP Client (reused from v5)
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
                                "clientInfo": {"name": "e2e-v6", "version": "1"}}})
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
    """Clean working directory for each scenario."""
    d = os.path.join(WORK_DIR, f"run-{time.time_ns()}")
    os.makedirs(d, exist_ok=True)
    return d


# ============================================================================
# Part A: Scripted Integration Tests
# ============================================================================

def s1_memory_store_query(mcp):
    """Memory store + TF-IDF query with relevance ranking."""
    t = TestResult("S1: memory store + query (TF-IDF ranking)")
    print(f"\n  ── {t.name} ──")

    # Store 4 nodes with varying topics
    n1 = mcp.call_json("memory", {
        "operation": "store",
        "content": "Redis supports sorted sets, hashes, streams and pub/sub messaging",
        "type": "evidence",
        "tags": ["redis", "data-structures", "messaging"],
    })
    t.check("store #1 returns ID", n1.get("stored", {}).get("id", "").startswith("mem_"))
    t.check("store #1 totalNodes=1", n1.get("totalNodes") == 1)

    n2 = mcp.call_json("memory", {
        "operation": "store",
        "content": "Memcached is a simple key-value cache with multi-threading support",
        "type": "evidence",
        "tags": ["memcached", "caching", "performance"],
    })
    t.check("store #2 totalNodes=2", n2.get("totalNodes") == 2)

    n3 = mcp.call_json("memory", {
        "operation": "store",
        "content": "React Server Components enable server-side rendering with streaming",
        "type": "thought",
        "tags": ["react", "ssr", "frontend"],
    })
    t.check("store #3 totalNodes=3", n3.get("totalNodes") == 3)

    n4 = mcp.call_json("memory", {
        "operation": "store",
        "content": "Redis cluster provides horizontal scaling via hash slot sharding",
        "type": "conclusion",
        "tags": ["redis", "scaling", "distributed"],
        "sourceThought": 5,
    })
    t.check("store #4 with sourceThought", n4.get("stored", {}).get("id") is not None)

    # Query: should rank Redis nodes higher
    q1 = mcp.call_json("memory", {
        "operation": "query",
        "query": "Redis data structures and scaling",
        "limit": 3,
    })
    results = q1.get("results", [])
    t.check("query returns results", len(results) > 0, f"got {len(results)}")
    t.check("query searched all 4 nodes", q1.get("totalSearched") == 4)

    # Top results should be Redis-related
    top_ids = [r["id"] for r in results[:2]]
    redis_ids = [n1["stored"]["id"], n4["stored"]["id"]]
    t.check("top 2 results are Redis nodes",
            all(rid in top_ids for rid in redis_ids),
            f"top2={top_ids}, redis={redis_ids}")

    # React node should NOT be in top 2
    react_id = n3["stored"]["id"]
    t.check("React node not in top 2 for Redis query",
            react_id not in top_ids,
            f"react_id={react_id}")

    # Query for React
    q2 = mcp.call_json("memory", {
        "operation": "query",
        "query": "React server rendering streaming",
    })
    r2 = q2.get("results", [])
    t.check("React query: top result is React node",
            len(r2) > 0 and r2[0]["id"] == react_id,
            f"top={r2[0]['id'] if r2 else 'none'}")

    # Verify sourceThought preserved in query results
    n4_in_results = [r for r in results if r["id"] == n4["stored"]["id"]]
    if n4_in_results:
        t.check("sourceThought preserved in query",
                n4_in_results[0].get("sourceThought") == 5,
                f"got {n4_in_results[0].get('sourceThought')}")
    else:
        t.check("sourceThought preserved in query", False, "node not in results")

    return t


def s2_memory_connect_graph(mcp):
    """Memory connect + graph traversal."""
    t = TestResult("S2: memory connect + graph traversal")
    print(f"\n  ── {t.name} ──")

    # Create a small knowledge graph
    hyp = mcp.call_json("memory", {
        "operation": "store", "content": "Redis is better for complex caching needs",
        "type": "hypothesis", "tags": ["redis"],
    })
    ev1 = mcp.call_json("memory", {
        "operation": "store", "content": "Redis sorted sets enable real-time leaderboards",
        "type": "evidence", "tags": ["redis", "leaderboard"],
    })
    ev2 = mcp.call_json("memory", {
        "operation": "store", "content": "Redis pub/sub handles 1M+ msg/sec",
        "type": "evidence", "tags": ["redis", "pubsub"],
    })
    contra = mcp.call_json("memory", {
        "operation": "store", "content": "Redis is single-threaded, may bottleneck on CPU",
        "type": "evidence", "tags": ["redis", "limitation"],
    })

    hyp_id = hyp["stored"]["id"]
    ev1_id = ev1["stored"]["id"]
    ev2_id = ev2["stored"]["id"]
    contra_id = contra["stored"]["id"]

    # Connect: ev1 supports hypothesis
    c1 = mcp.call_json("memory", {
        "operation": "connect", "sourceId": ev1_id, "targetId": hyp_id, "relation": "supports",
    })
    t.check("connect ev1→hyp (supports)", c1.get("connected") is True)
    t.check("connect response shows connection",
            len(c1.get("sourceConnections", [])) == 1)

    # Connect: ev2 supports hypothesis
    c2 = mcp.call_json("memory", {
        "operation": "connect", "sourceId": ev2_id, "targetId": hyp_id, "relation": "supports",
    })
    t.check("connect ev2→hyp (supports)", c2.get("connected") is True)

    # Connect: contra contradicts hypothesis
    c3 = mcp.call_json("memory", {
        "operation": "connect", "sourceId": contra_id, "targetId": hyp_id, "relation": "contradicts",
    })
    t.check("connect contra→hyp (contradicts)", c3.get("connected") is True)

    # Duplicate connection should fail
    c4 = mcp.call_json("memory", {
        "operation": "connect", "sourceId": ev1_id, "targetId": hyp_id, "relation": "supports",
    })
    t.check("duplicate connection rejected", c4.get("error") is not None,
            f"got error={c4.get('error')}")

    # Invalid source ID
    c5 = mcp.call_json("memory", {
        "operation": "connect", "sourceId": "nonexistent", "targetId": hyp_id, "relation": "supports",
    })
    t.check("invalid sourceId returns error", c5.get("error") is not None)

    # Stats should show 4 nodes, 3 connections
    stats = mcp.call_json("memory", {"operation": "list-libraries"})
    s = stats.get("activeStats", {})
    t.check("4 nodes total", s.get("nodeCount") == 4, f"got {s.get('nodeCount')}")
    t.check("3 connections total", s.get("connectionCount") == 3, f"got {s.get('connectionCount')}")
    t.check("byType correct",
            s.get("byType", {}).get("hypothesis") == 1 and s.get("byType", {}).get("evidence") == 3,
            f"got {s.get('byType')}")

    return t


def s3_memory_multi_library(mcp):
    """Memory multi-library: isolation + switch + persistence."""
    t = TestResult("S3: memory multi-library isolation")
    print(f"\n  ── {t.name} ──")

    # Store in default library
    mcp.call_json("memory", {
        "operation": "store", "content": "Default library node A",
        "type": "thought", "tags": ["default"],
    })
    mcp.call_json("memory", {
        "operation": "store", "content": "Default library node B",
        "type": "evidence", "tags": ["default"],
    })

    libs1 = mcp.call_json("memory", {"operation": "list-libraries"})
    t.check("default library has 2 nodes",
            libs1.get("activeStats", {}).get("nodeCount") == 2)

    # Switch to project-x
    sw = mcp.call_json("memory", {"operation": "switch-library", "library": "project-x"})
    t.check("switch to project-x", sw.get("current") == "project-x")
    t.check("project-x starts empty", sw.get("nodeCount") == 0)

    # Store in project-x
    mcp.call_json("memory", {
        "operation": "store", "content": "Project X specific knowledge",
        "type": "hypothesis", "tags": ["project-x"],
    })

    # Query in project-x should not find default nodes
    q = mcp.call_json("memory", {"operation": "query", "query": "Default library"})
    t.check("project-x query: no default nodes",
            len(q.get("results", [])) == 0,
            f"got {len(q.get('results', []))} results")

    # List libraries should show both
    libs2 = mcp.call_json("memory", {"operation": "list-libraries"})
    lib_names = libs2.get("libraries", [])
    t.check("list shows both libraries",
            "default" in lib_names and "project-x" in lib_names,
            f"got {lib_names}")
    t.check("active is project-x",
            libs2.get("activeLibrary") == "project-x")

    # Switch back to default
    sw2 = mcp.call_json("memory", {"operation": "switch-library", "library": "default"})
    t.check("switch back: nodeCount=2", sw2.get("nodeCount") == 2)

    # Query in default should find default nodes
    q2 = mcp.call_json("memory", {"operation": "query", "query": "Default library node"})
    t.check("default query finds nodes", len(q2.get("results", [])) == 2,
            f"got {len(q2.get('results', []))}")

    return t


def s4_meta_thought_uncertainty(mcp):
    """meta_thought → reflect detects uncertainty signals."""
    t = TestResult("S4: meta_thought uncertainty detection in reflect")
    print(f"\n  ── {t.name} ──")

    # Think with various meta_thought patterns
    thoughts = [
        {
            "thought": "Database connection pool exhaustion seems likely",
            "meta_thought": "I'm fairly confident about this diagnosis",
            "reasoningQuality": "high",
        },
        {
            "thought": "Maybe it's a DNS resolution issue in the container",
            "meta_thought": "I'm unsure about this — pure speculation based on limited evidence",
            "reasoningQuality": "medium",
        },
        {
            "thought": "Thread deadlock could also be a factor",
            "meta_thought": "This is a guess based on assumption that the app uses thread pool. Might be biased by past experience.",
            "reasoningQuality": "low",
        },
        {
            "thought": "Looking at it again, connection pool is most probable",
            "meta_thought": "More confident now but still might be overlooking network-level issues",
            "reasoningQuality": "high",
        },
        {
            "thought": "Conclusion: connection pool leak with possible DNS complication",
            "meta_thought": None,  # No meta_thought — should not be flagged
            "reasoningQuality": "medium",
        },
    ]

    for i, th in enumerate(thoughts):
        args = {
            "thought": th["thought"],
            "thoughtNumber": i + 1,
            "totalThoughts": len(thoughts),
            "nextThoughtNeeded": i < len(thoughts) - 1,
            "reasoningQuality": th["reasoningQuality"],
        }
        if th["meta_thought"]:
            args["meta_thought"] = th["meta_thought"]
        mcp.call_json("think", args)

    # Reflect meta-cognition
    r = mcp.call_json("reflect", {"focus": "meta-cognition"})
    sugg = r.get("suggestions", [])
    mc = r.get("metaCognition")
    sugg_text = " ".join(sugg).lower()

    t.check("metaCognition exists", mc is not None)
    t.check("assessed=5", mc and mc.get("assessed") == 5)

    # Check uncertainty detection
    t.check("detects uncertainty in suggestions",
            "uncertainty" in sugg_text or "meta-thought" in sugg_text,
            f"sugg_preview={sugg_text[:200]}")

    # Step 2 has "unsure" → should be flagged
    t.check("step #2 flagged (unsure)", "#2" in sugg_text,
            f"looking for #2 in: {sugg_text[:200]}")

    # Step 3 has "guess", "assumption", "biased" → should be flagged
    t.check("step #3 flagged (guess/assumption/biased)", "#3" in sugg_text,
            f"looking for #3")

    # Step 4 has "overlooking" → should be flagged
    t.check("step #4 flagged (overlooking)", "#4" in sugg_text,
            f"looking for #4")

    # Step 5 has no meta_thought → should NOT be flagged for uncertainty
    # (it may appear in weakSpots for rQ reasons, but not for meta_thought uncertainty)
    # Check the meta_thought specific suggestion
    meta_sugg = [s for s in sugg if "meta-thought" in s.lower() and "uncertainty" in s.lower()]
    if meta_sugg:
        t.check("step #5 not in meta_thought flags",
                "#5" not in meta_sugg[0],
                f"meta_sugg: {meta_sugg[0][:100]}")
    else:
        t.check("step #5 not in meta_thought flags", True, "no meta_thought uncertainty line")

    # Verify meta_thought count suggestion
    t.check("reports 4/5 have meta_thought",
            any("4/5" in s for s in sugg) or any("4" in s and "5" in s and "meta" in s.lower() for s in sugg),
            f"looking for 4/5 in sugg")

    return t


def s5_meta_thought_plus_rq_combined(mcp):
    """meta_thought + rQ combined → comprehensive meta-cognition analysis."""
    t = TestResult("S5: meta_thought + rQ combined analysis")
    print(f"\n  ── {t.name} ──")

    # Declining quality + increasing uncertainty
    thoughts = [
        ("Solid first analysis of the problem", "high", None),
        ("Building on prior work with good evidence", "high", "Strong foundation here"),
        ("Starting to explore less certain territory", "medium", "I might be biased toward familiar patterns"),
        ("This hypothesis is quite weak", "low", "Pure guesswork, I'm assuming too much here"),
    ]

    for i, (text, rq, mt) in enumerate(thoughts):
        args = {
            "thought": text,
            "thoughtNumber": i + 1,
            "totalThoughts": len(thoughts),
            "nextThoughtNeeded": i < len(thoughts) - 1,
            "reasoningQuality": rq,
        }
        if mt:
            args["meta_thought"] = mt
        mcp.call_json("think", args)

    # Reflect ALL (not just meta-cognition) — should include everything
    r = mcp.call_json("reflect", {"focus": "all"})

    mc = r.get("metaCognition")
    t.check("metaCognition present in focus=all", mc is not None)
    if mc:
        t.check("distribution correct",
                mc.get("distribution") == {"high": 2, "medium": 1, "low": 1},
                f"got {mc.get('distribution')}")
        t.check("trend is declining", mc.get("trend") == "declining",
                f"got {mc.get('trend')}")
        t.check("weakSpots includes #4", 4 in mc.get("weakSpots", []),
                f"got {mc.get('weakSpots')}")

    sugg = r.get("suggestions", [])
    sugg_text = " ".join(sugg).lower()

    # Should detect both rQ decline AND meta_thought uncertainty
    t.check("mentions declining quality", "declining" in sugg_text or "📉" in sugg_text)
    t.check("mentions meta_thought uncertainty",
            "uncertainty" in sugg_text or "meta-thought" in sugg_text)

    # Also verify standard reflect fields work
    t.check("summary is non-empty string",
            isinstance(r.get("summary"), str) and len(r["summary"]) > 10)
    t.check("progress.totalThoughts == 4",
            r.get("progress", {}).get("totalThoughts") == 4)

    return t


def s6_memory_disabled(mcp_disabled):
    """Memory disabled in config → graceful error."""
    t = TestResult("S6: memory disabled → graceful error")
    print(f"\n  ── {t.name} ──")

    r = mcp_disabled.call_json("memory", {
        "operation": "store", "content": "This should fail", "type": "thought",
    })
    t.check("store returns error", r.get("error") is not None,
            f"got: {r}")
    t.check("error mentions disabled",
            "disabled" in r.get("error", "").lower() or "enabled" in r.get("error", "").lower(),
            f"error: {r.get('error')}")

    r2 = mcp_disabled.call_json("memory", {
        "operation": "query", "query": "anything",
    })
    t.check("query also returns error", r2.get("error") is not None)

    return t


def s7_memory_persistence(cwd):
    """Memory persists across server restarts."""
    t = TestResult("S7: memory persistence across restart")
    print(f"\n  ── {t.name} ──")

    # Session 1: store data
    mcp1 = MCPClient(BASE_DIR, cwd=cwd)
    n = mcp1.call_json("memory", {
        "operation": "store",
        "content": "Persistent knowledge that survives restarts",
        "type": "conclusion", "tags": ["persistence", "test"],
    })
    stored_id = n["stored"]["id"]
    t.check("session 1: stored node", stored_id.startswith("mem_"))
    mcp1.close()

    # Session 2: query data
    mcp2 = MCPClient(BASE_DIR, cwd=cwd)
    q = mcp2.call_json("memory", {
        "operation": "query", "query": "persistent knowledge restarts",
    })
    results = q.get("results", [])
    t.check("session 2: query finds stored node",
            len(results) > 0 and results[0]["id"] == stored_id,
            f"got {len(results)} results, top={results[0]['id'] if results else 'none'}")
    t.check("session 2: content matches",
            results[0].get("content", "").startswith("Persistent knowledge") if results else False)
    mcp2.close()

    return t


def run_part_a():
    print("\n" + "=" * 60)
    print("  PART A: Scripted Integration Tests (Sprint 2)")
    print("=" * 60)

    results = []

    # S1-S5: each gets fresh workdir + server
    for scenario_fn in [s1_memory_store_query, s2_memory_connect_graph,
                        s3_memory_multi_library, s4_meta_thought_uncertainty,
                        s5_meta_thought_plus_rq_combined]:
        cwd = fresh_workdir()
        mcp = MCPClient(BASE_DIR, cwd=cwd)
        try:
            r = scenario_fn(mcp)
            results.append(r)
        except Exception as e:
            print(f"    💥 EXCEPTION: {e}")
            import traceback; traceback.print_exc()
            r = TestResult(scenario_fn.__name__)
            r.check("scenario completed", False, str(e))
            results.append(r)
        finally:
            mcp.close()

    # S6: memory disabled — need custom config
    cwd6 = fresh_workdir()
    config_disabled = {
        "memory": {"enabled": False, "library": "default", "autoStore": False, "autoRecall": False}
    }
    with open(os.path.join(cwd6, ".deep-think.json"), "w") as f:
        json.dump(config_disabled, f)
    mcp6 = MCPClient(BASE_DIR, cwd=cwd6)
    try:
        results.append(s6_memory_disabled(mcp6))
    except Exception as e:
        print(f"    💥 EXCEPTION: {e}")
        r = TestResult("S6: memory disabled")
        r.check("scenario completed", False, str(e))
        results.append(r)
    finally:
        mcp6.close()

    # S7: persistence — same cwd for both sessions
    cwd7 = fresh_workdir()
    try:
        results.append(s7_memory_persistence(cwd7))
    except Exception as e:
        print(f"    💥 EXCEPTION: {e}")
        r = TestResult("S7: persistence")
        r.check("scenario completed", False, str(e))
        results.append(r)

    return results


# ============================================================================
# Part B: Claude-Driven Scenarios
# ============================================================================
def api_call(messages, tools):
    url = urllib.parse.urlparse(ANTHROPIC_BASE)
    conn = http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=120)
    body = json.dumps({
        "model": MODEL, "max_tokens": MAX_TOKENS,
        "messages": messages, "tools": tools,
    })
    conn.request("POST", url.path + "/v1/messages", body, {
        "x-api-key": ANTHROPIC_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
    })
    resp = conn.getresponse()
    data = json.loads(resp.read())
    conn.close()
    if data.get("error"):
        raise Exception(f"API error: {data['error']}")
    return data


def mcp_to_anthropic_tools(mcp_tools):
    out = []
    for t in mcp_tools:
        schema = t.get("inputSchema", {"type": "object"})
        if "type" not in schema:
            schema["type"] = "object"
        out.append({"name": t["name"], "description": t.get("description", ""),
                     "input_schema": schema})
    return out


CLAUDE_QUESTIONS = [
    {
        "id": "Q7-memory-augmented",
        "label": "Memory-augmented reasoning: store → query → decide",
        "prompt": """你正在做技术选型：PostgreSQL vs MySQL 作为新项目的主数据库。

请按以下步骤操作：
1. 用 strategize 选择合适的策略
2. 用 think 分析 PostgreSQL 的优势（2 步），每步用 reasoningQuality 评分
3. 用 memory store 将每个关键发现存入知识图谱（type 用 "evidence"，tags 用相关关键词）
4. 用 think 分析 MySQL 的优势（2 步）
5. 用 memory store 同样存入
6. 用 memory query "database selection criteria" 查看已存知识
7. 用 memory connect 建立至少一个 "supports" 或 "contradicts" 关系
8. 用 think 给出最终结论
9. 用 reflect 总结分析质量

每步都要执行，展示 memory 工具的完整工作流。""",
        "expected_tools": ["strategize", "think", "memory", "reflect"],
        "assertions": {
            "memory_store": 2,       # at least 2 store calls
            "memory_query": True,
            "memory_connect": True,
            "rq_used": True,
        },
    },
    {
        "id": "Q8-meta-thought-chain",
        "label": "meta_thought self-reflection chain",
        "prompt": """你在诊断一个复杂的 production bug：用户报告间歇性 500 错误，但只在工作日早 9-10 点出现。

请用 think 工具进行至少 5 步推理分析，遵循以下要求：
1. 每步都必须包含 reasoningQuality（高/中/低自评）
2. 每步都必须包含 meta_thought 参数 — 在其中坦诚评估：
   - 你对当前步骤的确定程度
   - 你可能有什么偏见或盲区
   - 你做了什么假设
3. 故意让推理质量有波动（不要全部评为 high）
4. 最后用 reflect focus="meta-cognition" 查看质量分析

重点测试：meta_thought 和 reasoningQuality 的配合使用。""",
        "expected_tools": ["think", "reflect"],
        "assertions": {
            "meta_thought_used": 3,  # at least 3 thinks with meta_thought
            "rq_varied": True,       # not all same rQ value
            "reflect_metacognition": True,
        },
    },
    {
        "id": "Q9-full-sprint2",
        "label": "Full Sprint 2 workflow integration",
        "prompt": """你在评估是否应该将公司的 monorepo 拆分成多个独立仓库。

完整使用所有增强功能：
1. strategize 选策略
2. think 进行分析（至少 4 步），每步包含 reasoningQuality + meta_thought
3. 中途用 memory store 保存关键发现
4. 用 memory query 查看是否有相关知识
5. 用 checkpoint save 保存进度
6. 用 reflect focus="meta-cognition" 获取完整分析
7. 给出最终结论

这是一个综合测试，验证 Sprint 1 和 Sprint 2 所有功能的协同工作。""",
        "expected_tools": ["strategize", "think", "memory", "checkpoint", "reflect"],
        "assertions": {
            "memory_store": 1,
            "memory_query": True,
            "checkpoint_save": True,
            "meta_thought_used": 2,
            "rq_used": True,
            "reflect_metacognition": True,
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
                resp_parsed = {}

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
        result.check(f"used {expected}", expected in tool_names,
                     f"tools: {sorted(set(tool_names))}")

    asserts = question.get("assertions", {})

    if "memory_store" in asserts:
        stores = [t for t in trace if t["tool"] == "memory" and t["args"].get("operation") == "store"]
        result.check(f"memory store ≥ {asserts['memory_store']}",
                     len(stores) >= asserts["memory_store"],
                     f"got {len(stores)}")

    if asserts.get("memory_query"):
        queries = [t for t in trace if t["tool"] == "memory" and t["args"].get("operation") == "query"]
        result.check("memory query called", len(queries) > 0, f"count={len(queries)}")

    if asserts.get("memory_connect"):
        connects = [t for t in trace if t["tool"] == "memory" and t["args"].get("operation") == "connect"]
        result.check("memory connect called", len(connects) > 0, f"count={len(connects)}")

    if asserts.get("checkpoint_save"):
        saves = [t for t in trace if t["tool"] == "checkpoint" and t["args"].get("operation") == "save"]
        result.check("checkpoint save called", len(saves) > 0)

    if asserts.get("rq_used"):
        thinks = [t for t in trace if t["tool"] == "think"]
        rq_count = sum(1 for t in thinks if t["args"].get("reasoningQuality"))
        result.check(f"rQ used in ≥50% thinks", rq_count >= len(thinks) * 0.5,
                     f"{rq_count}/{len(thinks)}")

    if "meta_thought_used" in asserts:
        thinks = [t for t in trace if t["tool"] == "think"]
        mt_count = sum(1 for t in thinks if t["args"].get("meta_thought"))
        result.check(f"meta_thought ≥ {asserts['meta_thought_used']}",
                     mt_count >= asserts["meta_thought_used"],
                     f"got {mt_count}/{len(thinks)}")

    if asserts.get("rq_varied"):
        thinks = [t for t in trace if t["tool"] == "think"]
        rq_vals = set(t["args"].get("reasoningQuality") for t in thinks if t["args"].get("reasoningQuality"))
        result.check("rQ has variety (not all same)", len(rq_vals) >= 2,
                     f"values={rq_vals}")

    if asserts.get("reflect_metacognition"):
        mc_reflects = [t for t in trace if t["tool"] == "reflect"
                       and t["args"].get("focus") in ("meta-cognition", "all")]
        result.check("reflect meta-cognition called", len(mc_reflects) > 0)
        if mc_reflects:
            mc_data = mc_reflects[0].get("response", {}).get("metaCognition")
            result.check("metaCognition in response", mc_data is not None)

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
    print("  PART B: Claude-Driven Scenarios (Sprint 2)")
    print("=" * 60)

    results = []
    for q in CLAUDE_QUESTIONS:
        print(f"\n  ── {q['id']}: {q['label']} ──")
        print(f"    ▶ Running ({MODEL})...", flush=True)
        t0 = time.time()
        try:
            r = run_claude_question(q)
            elapsed = time.time() - t0
            tc = r["tool_counts"]
            print(f"    ⏱ {elapsed:.1f}s, {r['turns']} turns, tools: {tc}")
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
        f"# E2E v6 — Sprint 2: Cognitive Memory + meta_thought",
        f"",
        f"**Date**: {now}",
        f"**Server**: mcp-deep-think v0.3.0",
        f"**Model** (Part B): {MODEL}",
        f"**Total time**: {elapsed:.0f}s",
        f"",
        f"---",
        f"",
    ]

    # === Part A ===
    lines += [
        "## Part A: Scripted Integration Tests",
        "",
        "| # | Scenario | Checks | Result |",
        "|---|----------|--------|--------|",
    ]
    for i, r in enumerate(part_a):
        status = "✅ PASS" if r.passed else "❌ FAIL"
        lines.append(f"| S{i+1} | {r.name} | {r.summary} | {status} |")

    lines += ["", "### Details", ""]
    for r in part_a:
        lines.append(f"#### {r.name}")
        lines.append("")
        for label, ok, detail in r.checks:
            mark = "✅" if ok else "❌"
            lines.append(f"- {mark} {label}" + (f" — {detail}" if detail else ""))
        lines.append("")

    # === Part B ===
    if part_b:
        lines += [
            "---", "",
            "## Part B: Claude-Driven Scenarios", "",
            f"**Model**: {MODEL}", "",
            "| # | Scenario | Turns | Time | Tool Calls | Checks | Result |",
            "|---|----------|-------|------|------------|--------|--------|",
        ]
        for r in part_b:
            tr = r["test_result"]
            status = "✅ PASS" if tr.passed else "❌ FAIL"
            tc_str = ", ".join(f"{k}={v}" for k, v in r["tool_counts"].items())
            lines.append(
                f"| {r['question_id']} | {r['label']} | {r['turns']} | {r['elapsed']}s "
                f"| {tc_str} | {tr.summary} | {status} |"
            )

        lines += ["", "### Details", ""]
        for r in part_b:
            tr = r["test_result"]
            lines += [
                f"#### {r['question_id']}: {r['label']}", "",
                f"- **Turns**: {r['turns']}, **Time**: {r['elapsed']}s",
                f"- **Tool calls**: {r['tool_counts']}", "",
            ]
            for label, ok, detail in tr.checks:
                mark = "✅" if ok else "❌"
                lines.append(f"- {mark} {label}" + (f" — {detail}" if detail else ""))
            lines.append("")

            # Trace
            lines += ["**Trace:**", "",
                       "| Turn | Tool | Key Args |",
                       "|------|------|----------|"]
            for t in r["trace"]:
                a = t["args"]
                if t["tool"] == "think":
                    parts = [f'#{a.get("thoughtNumber","?")}/{a.get("totalThoughts","?")}']
                    if a.get("reasoningQuality"): parts.append(f'rq={a["reasoningQuality"]}')
                    if a.get("stage"): parts.append(f'stg={a["stage"]}')
                    if a.get("meta_thought"): parts.append(f'mt="{a["meta_thought"][:50]}..."')
                    args_s = ", ".join(parts)
                elif t["tool"] == "memory":
                    op = a.get("operation", "?")
                    if op == "store":
                        args_s = f'store [{a.get("type","?")}] tags={a.get("tags",[])}'
                    elif op == "query":
                        args_s = f'query "{a.get("query","")[:40]}"'
                    elif op == "connect":
                        args_s = f'connect {a.get("relation","?")} {a.get("sourceId","?")[:12]}→{a.get("targetId","?")[:12]}'
                    else:
                        args_s = op
                elif t["tool"] == "strategize":
                    args_s = f'{a.get("operation", a.get("action","?"))} {a.get("strategy","")}'.strip()
                elif t["tool"] == "reflect":
                    args_s = f'focus={a.get("focus","all")}'
                elif t["tool"] == "checkpoint":
                    args_s = f'{a.get("operation","?")} {a.get("name","")}'.strip()
                else:
                    args_s = json.dumps(a, ensure_ascii=False)[:60]
                lines.append(f"| {t['turn']} | {t['tool']} | {args_s.replace('|','\\|')} |")
            lines.append("")

    # === Summary ===
    all_tests = part_a + [r["test_result"] for r in part_b]
    total = len(all_tests)
    passed = sum(1 for t in all_tests if t.passed)
    total_checks = sum(len(t.checks) for t in all_tests)
    passed_checks = sum(sum(1 for _, ok, _ in t.checks if ok) for t in all_tests)

    lines += [
        "---", "",
        "## Overall Summary", "",
        f"- **Scenarios**: {passed}/{total} passed",
        f"- **Checks**: {passed_checks}/{total_checks} passed",
        "",
    ]
    if passed < total:
        failed = [t.name for t in all_tests if not t.passed]
        lines.append(f"**Failed**: {', '.join(failed)}")
        lines.append("")

    # Sprint 2 feature table
    if part_b:
        lines += [
            "### Sprint 2 Feature Adoption (Part B)", "",
            "| Feature | Q7 | Q8 | Q9 |",
            "|---------|----|----|-----|",
        ]
        features = {
            "memory store": lambda t: any(x["tool"] == "memory" and x["args"].get("operation") == "store" for x in t),
            "memory query": lambda t: any(x["tool"] == "memory" and x["args"].get("operation") == "query" for x in t),
            "memory connect": lambda t: any(x["tool"] == "memory" and x["args"].get("operation") == "connect" for x in t),
            "meta_thought": lambda t: any(x["tool"] == "think" and x["args"].get("meta_thought") for x in t),
            "reasoningQuality": lambda t: any(x["tool"] == "think" and x["args"].get("reasoningQuality") for x in t),
            "reflect meta-cog": lambda t: any(x["tool"] == "reflect" and x["args"].get("focus") in ("meta-cognition","all") for x in t),
        }
        for feat, check_fn in features.items():
            cells = []
            for r in part_b:
                cells.append("✅" if check_fn(r["trace"]) else "❌")
            lines.append(f"| {feat} | {' | '.join(cells)} |")
        lines.append("")

    return "\n".join(lines)


# ============================================================================
# Main
# ============================================================================
def main():
    run_claude = "--claude" in sys.argv

    print("🧪 E2E v6 — Sprint 2: Cognitive Memory + meta_thought")
    print(f"   Part A: Scripted integration (7 scenarios)")
    print(f"   Part B: Claude-driven {'(3 scenarios)' if run_claude else '(skipped, use --claude)'}")
    print(f"   Time: {datetime.datetime.now().strftime('%Y-%m-%d %H:%M')}")

    t0 = time.time()

    part_a = run_part_a()

    part_b_results = []
    if run_claude:
        part_b_results = run_part_b()

    elapsed = time.time() - t0

    # Summary
    print("\n" + "=" * 60)
    print("  FINAL SUMMARY")
    print("=" * 60)

    all_tests = part_a + [r["test_result"] for r in part_b_results]
    total_checks = sum(len(t.checks) for t in all_tests)
    passed_checks = sum(sum(1 for _, ok, _ in t.checks if ok) for t in all_tests)

    for t in all_tests:
        mark = "✅" if t.passed else "❌"
        print(f"  {mark} {t.name} ({t.summary})")

    print(f"\n  Total: {passed_checks}/{total_checks} checks, {len(all_tests)} scenarios")
    print(f"  Time: {elapsed:.1f}s")

    # Save report
    report = generate_report(part_a, part_b_results, elapsed)
    report_path = os.path.join(BASE_DIR, "e2e-v6.md")
    with open(report_path, "w") as f:
        f.write(report)
    print(f"\n  📄 Report → {report_path}")

    # Save raw
    raw = {
        "timestamp": datetime.datetime.now().isoformat(),
        "server_version": "0.3.0",
        "model": MODEL,
        "part_a": [{"name": r.name, "passed": r.passed, "summary": r.summary,
                     "checks": r.checks} for r in part_a],
        "part_b": [{
            "question_id": r["question_id"], "label": r["label"],
            "turns": r["turns"], "elapsed": r["elapsed"],
            "tool_counts": r["tool_counts"], "trace": r["trace"],
            "final_text": r["final_text"],
            "passed": r["test_result"].passed,
            "checks": r["test_result"].checks,
        } for r in part_b_results],
    }
    raw_path = os.path.join(BASE_DIR, "e2e-v6-raw.json")
    with open(raw_path, "w") as f:
        json.dump(raw, f, indent=2, ensure_ascii=False, default=str)
    print(f"  💾 Raw data → {raw_path}")

    sys.exit(0 if all(t.passed for t in all_tests) else 1)


if __name__ == "__main__":
    main()
