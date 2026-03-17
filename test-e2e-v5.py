#!/usr/bin/env python3
"""
E2E v5: Gap coverage — test checkpoint, branch, and meta-cognition paths
Two parts:
  Part A: Scripted integration (deterministic, direct MCP calls, no LLM)
  Part B: Claude-driven scenarios (explicit prompts targeting missing paths)

Usage:
  python test-e2e-v5.py              # Part A only (fast, ~10s)
  python test-e2e-v5.py --claude     # Part A + Part B (~3min)
"""
import subprocess, json, sys, os, time, threading, datetime, select, shutil
import http.client, urllib.parse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CHECKPOINT_DIR = "/tmp/mcp-deep-think-e2e-v5"

# --- Config ---
ANTHROPIC_BASE = "https://aicore-llm-proxy.internal.cfapps.eu12.hana.ondemand.com/anthropic"
with open(os.path.expanduser("~/.nanobot/config.json")) as f:
    ANTHROPIC_KEY = json.load(f)["providers"]["anthropic"]["apiKey"]
MODEL = "claude-sonnet-4-20250514"
MAX_TURNS = 15
MAX_TOKENS = 4096

# ============================================================================
# MCP Client (reusable)
# ============================================================================
class MCPClient:
    def __init__(self, server_dir, env_extra=None):
        env = {**os.environ}
        if env_extra:
            env.update(env_extra)
        self.proc = subprocess.Popen(
            ["node", f"{server_dir}/dist/index.js"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=env)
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
                                "clientInfo": {"name": "e2e-v5", "version": "1"}}})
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
        """Call tool and parse first content text as JSON."""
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
# Part A: Scripted Integration Tests
# ============================================================================
class TestResult:
    def __init__(self, name):
        self.name = name
        self.checks = []   # [(label, passed, detail)]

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


def scenario_1_checkpoint_stage(mcp):
    """Checkpoint save/load preserves stageState."""
    t = TestResult("S1: checkpoint stageState round-trip")
    print(f"\n  ── {t.name} ──")

    # 1. Set strategy
    r = mcp.call_json("strategize", {"operation": "set", "strategy": "first-principles"})
    t.check("strategize set → first-principles",
            r.get("activated") == "first-principles",
            f"got activated={r.get('activated')}")

    # 2. Think #1 with stage
    r1 = mcp.call_json("think", {
        "thought": "Identify the core problem: caching layer design",
        "thoughtNumber": 1, "totalThoughts": 5, "nextThoughtNeeded": True,
        "stage": "identify_problem", "reasoningQuality": "high", "confidence": 0.9,
    })
    t.check("think #1 accepted", r1.get("thoughtNumber") == 1)

    # 3. Think #2 with stage
    r2 = mcp.call_json("think", {
        "thought": "Assumption: Redis is always better for complex data structures",
        "thoughtNumber": 2, "totalThoughts": 5, "nextThoughtNeeded": True,
        "stage": "list_assumptions", "reasoningQuality": "medium", "confidence": 0.7,
    })
    t.check("think #2 accepted", r2.get("thoughtNumber") == 2)

    # 4. Save checkpoint
    cp_save = mcp.call_json("checkpoint", {"operation": "save", "name": "mid-analysis"})
    t.check("checkpoint saved", cp_save.get("saved") == "mid-analysis",
            f"thoughtCount={cp_save.get('thoughtCount')}")

    # 5. Think #3 (after save — this should NOT be in checkpoint)
    r3 = mcp.call_json("think", {
        "thought": "Challenge: Memcached is simpler and may be sufficient",
        "thoughtNumber": 3, "totalThoughts": 5, "nextThoughtNeeded": True,
        "stage": "challenge_assumptions", "reasoningQuality": "low", "confidence": 0.4,
    })
    t.check("think #3 (post-save) accepted", r3.get("thoughtNumber") == 3)

    # 6. Verify reflect sees 3 thoughts
    refl_before = mcp.call_json("reflect", {"focus": "progress"})
    thoughts_before_load = refl_before.get("progress", {}).get("totalThoughts", 0)
    t.check("reflect sees 3 thoughts before load", thoughts_before_load == 3,
            f"got {thoughts_before_load}")

    # 7. Load checkpoint
    cp_load = mcp.call_json("checkpoint", {"operation": "load", "name": "mid-analysis"})
    t.check("checkpoint loaded", cp_load.get("loaded") == "mid-analysis",
            f"thoughtCount={cp_load.get('thoughtCount')}")
    t.check("checkpoint has 2 thoughts", cp_load.get("thoughtCount") == 2)

    # 8. Verify reflect sees only 2 thoughts after load
    refl_after = mcp.call_json("reflect", {"focus": "progress"})
    thoughts_after_load = refl_after.get("progress", {}).get("totalThoughts", 0)
    t.check("reflect sees 2 thoughts after load", thoughts_after_load == 2,
            f"got {thoughts_after_load}")

    # 9. Verify stage is restored — think #3 again should work from list_assumptions
    r3b = mcp.call_json("think", {
        "thought": "Re-thinking: challenge from different angle",
        "thoughtNumber": 3, "totalThoughts": 5, "nextThoughtNeeded": True,
        "stage": "challenge_assumptions", "reasoningQuality": "high",
    })
    t.check("think #3 after reload accepted", r3b.get("thoughtNumber") == 3)
    # Stage info is at top level: currentStage, nextValidStages, stageProgress
    cs = r3b.get("currentStage")
    nvs = r3b.get("nextValidStages")
    sp = r3b.get("stageProgress")
    t.check("stage info present after reload",
            cs is not None or sp is not None,
            f"currentStage={cs}, progress={sp}, nextValid={nvs}")

    return t


def scenario_2_checkpoint_list_stage(mcp):
    """Checkpoint list shows currentStage per checkpoint."""
    t = TestResult("S2: checkpoint list shows currentStage")
    print(f"\n  ── {t.name} ──")

    mcp.call_json("strategize", {"operation": "set", "strategy": "first-principles"})

    # Save at stage identify_problem
    mcp.call_json("think", {
        "thought": "Step 1 of analysis", "thoughtNumber": 1, "totalThoughts": 3,
        "nextThoughtNeeded": True, "stage": "identify_problem",
    })
    mcp.call_json("checkpoint", {"operation": "save", "name": "at-identify"})

    # Advance to list_assumptions, save again
    mcp.call_json("think", {
        "thought": "Step 2 of analysis", "thoughtNumber": 2, "totalThoughts": 3,
        "nextThoughtNeeded": True, "stage": "list_assumptions",
    })
    mcp.call_json("checkpoint", {"operation": "save", "name": "at-assumptions"})

    # List checkpoints
    cp_list = mcp.call_json("checkpoint", {"operation": "list"})
    cps = {cp["name"]: cp for cp in cp_list.get("checkpoints", [])}

    t.check("2 checkpoints listed", len(cps) >= 2, f"got {len(cps)}")

    cp1 = cps.get("at-identify", {})
    t.check("at-identify: currentStage=identify_problem",
            cp1.get("currentStage") == "identify_problem",
            f"got {cp1.get('currentStage')}")
    t.check("at-identify: thoughtCount=1", cp1.get("thoughtCount") == 1)
    t.check("at-identify: strategy=first-principles", cp1.get("strategy") == "first-principles")

    cp2 = cps.get("at-assumptions", {})
    t.check("at-assumptions: currentStage=list_assumptions",
            cp2.get("currentStage") == "list_assumptions",
            f"got {cp2.get('currentStage')}")
    t.check("at-assumptions: thoughtCount=2", cp2.get("thoughtCount") == 2)

    return t


def scenario_3_branch_compare(mcp):
    """Branch create, list, compare flow."""
    t = TestResult("S3: branch create → list → compare")
    print(f"\n  ── {t.name} ──")

    # Base thought
    mcp.call_json("think", {
        "thought": "We need to choose between Redis and Memcached for our caching layer",
        "thoughtNumber": 1, "totalThoughts": 5, "nextThoughtNeeded": True,
    })

    # Branch A: Redis analysis
    mcp.call_json("think", {
        "thought": "Redis offers rich data structures (sorted sets, hashes, streams), persistence via RDB/AOF, built-in pub/sub, and Lua scripting. Great for complex use cases.",
        "thoughtNumber": 2, "totalThoughts": 5, "nextThoughtNeeded": True,
        "branchFromThought": 1, "branchId": "redis-path",
        "tags": ["redis", "analysis"],
    })
    mcp.call_json("think", {
        "thought": "Redis cluster supports sharding, but single-threaded per shard. Memory overhead is higher than Memcached due to data structure metadata.",
        "thoughtNumber": 3, "totalThoughts": 5, "nextThoughtNeeded": True,
        "branchFromThought": 1, "branchId": "redis-path",
        "tags": ["redis", "scalability"],
    })

    # Branch B: Memcached analysis
    mcp.call_json("think", {
        "thought": "Memcached is multi-threaded, simpler protocol, lower memory overhead per key. Best for simple key-value caching with high throughput.",
        "thoughtNumber": 4, "totalThoughts": 5, "nextThoughtNeeded": True,
        "branchFromThought": 1, "branchId": "memcached-path",
        "tags": ["memcached", "analysis"],
    })
    mcp.call_json("think", {
        "thought": "Memcached has no persistence, no pub/sub, limited data types (string only). Consistent hashing for horizontal scaling.",
        "thoughtNumber": 5, "totalThoughts": 5, "nextThoughtNeeded": False,
        "branchFromThought": 1, "branchId": "memcached-path",
        "tags": ["memcached", "limitations"],
    })

    # List branches
    bl = mcp.call_json("branch", {"operation": "list"})
    branches = {b["id"]: b for b in bl.get("branches", [])}
    t.check("2 branches exist", len(branches) == 2, f"got {list(branches.keys())}")
    t.check("redis-path has 2 thoughts", branches.get("redis-path", {}).get("thoughtCount") == 2)
    t.check("memcached-path has 2 thoughts", branches.get("memcached-path", {}).get("thoughtCount") == 2)

    # Compare branches
    cmp = mcp.call_json("branch", {
        "operation": "compare",
        "branchA": "redis-path",
        "branchB": "memcached-path",
    })
    t.check("compare returns result", "agreements" in cmp or "uniqueToA" in cmp,
            f"keys={list(cmp.keys())}")
    t.check("compare has branchA/branchB labels",
            cmp.get("branchA") == "redis-path" and cmp.get("branchB") == "memcached-path",
            f"A={cmp.get('branchA')}, B={cmp.get('branchB')}")
    t.check("uniqueToA is non-empty (branches have distinct content)",
            len(cmp.get("uniqueToA", [])) > 0 or len(cmp.get("uniqueToB", [])) > 0,
            f"uniqueToA={len(cmp.get('uniqueToA',[]))}, uniqueToB={len(cmp.get('uniqueToB',[]))}")

    # Merge
    merge = mcp.call_json("branch", {
        "operation": "merge",
        "branchA": "redis-path",
        "branchB": "memcached-path",
        "mergeConclusion": "Redis is better for our use case due to complex caching needs",
        "winningBranch": "redis-path",
        "rationale": "Need pub/sub and sorted sets for leaderboard feature",
    })
    t.check("merge accepted", merge.get("merged") or "conclusion" in merge or not merge.get("isError"),
            f"keys={list(merge.keys())}")

    return t


def scenario_4_reflect_metacognition(mcp):
    """Reflect meta-cognition returns structured MetaCognitionAnalysis."""
    t = TestResult("S4: reflect meta-cognition → structured output")
    print(f"\n  ── {t.name} ──")

    # Declining quality pattern: high → high → medium → low → medium
    thoughts = [
        ("Identify the problem space clearly", "high", 0.9),
        ("List key assumptions about the domain", "high", 0.85),
        ("Analyze cost implications — this gets murky", "medium", 0.7),
        ("Weak analysis of operational complexity", "low", 0.3),
        ("Rebuild understanding with clearer framing", "medium", 0.6),
    ]
    for i, (text, rq, conf) in enumerate(thoughts):
        mcp.call_json("think", {
            "thought": text,
            "thoughtNumber": i + 1,
            "totalThoughts": len(thoughts),
            "nextThoughtNeeded": i < len(thoughts) - 1,
            "reasoningQuality": rq,
            "confidence": conf,
        })

    # Reflect with meta-cognition focus
    r = mcp.call_json("reflect", {"focus": "meta-cognition"})

    # Check structured metaCognition field
    mc = r.get("metaCognition")
    t.check("metaCognition field exists", mc is not None, f"got type={type(mc)}")

    if mc:
        t.check("assessed count", mc.get("assessed") == 5, f"got {mc.get('assessed')}")
        t.check("total count", mc.get("total") == 5, f"got {mc.get('total')}")

        dist = mc.get("distribution", {})
        t.check("distribution.high == 2", dist.get("high") == 2, f"got {dist.get('high')}")
        t.check("distribution.medium == 2", dist.get("medium") == 2, f"got {dist.get('medium')}")
        t.check("distribution.low == 1", dist.get("low") == 1, f"got {dist.get('low')}")

        t.check("trend is 'declining'", mc.get("trend") == "declining", f"got {mc.get('trend')}")

        ws = mc.get("weakSpots", [])
        t.check("weakSpots includes thought #4", 4 in ws, f"got {ws}")
    else:
        # All sub-checks fail
        for label in ["assessed", "total", "distribution.high", "distribution.medium",
                       "distribution.low", "trend", "weakSpots"]:
            t.check(label, False, "metaCognition is None")

    # Check suggestions text
    sugg = r.get("suggestions", [])
    t.check("suggestions mention 'declining'", any("declining" in s.lower() or "📉" in s for s in sugg),
            f"suggestions={sugg[:2]}")
    t.check("suggestions mention thought #4", any("4" in s for s in sugg),
            f"looking for weak spot mention")

    return t


def scenario_5_reflect_metacognition_no_rq(mcp):
    """Reflect meta-cognition gracefully handles no rQ data."""
    t = TestResult("S5: reflect meta-cognition without rQ → graceful")
    print(f"\n  ── {t.name} ──")

    # Think 3 times WITHOUT reasoningQuality
    for i in range(3):
        mcp.call_json("think", {
            "thought": f"Analysis step {i+1} without quality rating",
            "thoughtNumber": i + 1, "totalThoughts": 3,
            "nextThoughtNeeded": i < 2,
        })

    r = mcp.call_json("reflect", {"focus": "meta-cognition"})

    sugg = r.get("suggestions", [])
    t.check("suggestion about missing rQ",
            any("no" in s.lower() and "quality" in s.lower() for s in sugg),
            f"suggestions={sugg}")

    mc = r.get("metaCognition")
    t.check("metaCognition is None/absent when no rQ", mc is None,
            f"got {mc}")

    return t


def scenario_6_reflect_all_includes_metacognition(mcp):
    """Reflect focus=all also includes metaCognition when rQ data exists."""
    t = TestResult("S6: reflect(all) includes metaCognition")
    print(f"\n  ── {t.name} ──")

    for i, rq in enumerate(["high", "medium", "high", "high"]):
        mcp.call_json("think", {
            "thought": f"Structured analysis step {i+1}",
            "thoughtNumber": i + 1, "totalThoughts": 4,
            "nextThoughtNeeded": i < 3,
            "reasoningQuality": rq, "confidence": 0.8,
        })

    r = mcp.call_json("reflect", {"focus": "all"})

    mc = r.get("metaCognition")
    t.check("metaCognition present in focus=all", mc is not None)
    if mc:
        t.check("trend is stable or improving",
                mc.get("trend") in ("stable", "improving", "insufficient-data"),
                f"got {mc.get('trend')}")
        t.check("distribution sums to 4",
                sum(mc.get("distribution", {}).values()) == 4,
                f"dist={mc.get('distribution')}")

    # Also check other reflect fields still work
    t.check("summary present", isinstance(r.get("summary"), str) and len(r["summary"]) > 0)
    t.check("progress present", r.get("progress") is not None)
    t.check("patterns is list", isinstance(r.get("patterns"), list))

    return t


def run_part_a():
    """Run all scripted integration scenarios."""
    print("\n" + "=" * 60)
    print("  PART A: Scripted Integration Tests")
    print("=" * 60)

    results = []

    # Each scenario gets a fresh MCP server (clean state)
    scenarios = [
        scenario_1_checkpoint_stage,
        scenario_2_checkpoint_list_stage,
        scenario_3_branch_compare,
        scenario_4_reflect_metacognition,
        scenario_5_reflect_metacognition_no_rq,
        scenario_6_reflect_all_includes_metacognition,
    ]

    for scenario_fn in scenarios:
        # Clean checkpoint dir between scenarios
        if os.path.exists(CHECKPOINT_DIR):
            shutil.rmtree(CHECKPOINT_DIR)
        os.makedirs(CHECKPOINT_DIR, exist_ok=True)

        mcp = MCPClient(BASE_DIR, env_extra={
            "MCP_DEEP_THINK_STRATEGY": "balanced",
            "MCP_DEEP_THINK_PERSIST_DIR": CHECKPOINT_DIR,
        })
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
        "id": "Q4-checkpoint-resume",
        "label": "Checkpoint save + load + resume",
        "prompt": """你在分析一个系统设计问题：设计一个支持百万并发的即时通讯系统。

请严格按以下步骤操作：
1. 用 strategize 设置 first-principles 策略
2. 用 think 完成前 2 步分析（使用 stage 和 reasoningQuality 参数）
3. 用 checkpoint save 保存进度（命名为 "phase-1-done"）
4. 继续用 think 完成第 3 步分析
5. 用 checkpoint load 恢复到 "phase-1-done"（模拟回退）
6. 从恢复点重新开始第 3 步（验证状态恢复正确）
7. 用 reflect focus="meta-cognition" 查看推理质量分析

每一步都必须执行，不要跳过任何步骤。""",
        "expected_tools": ["strategize", "think", "checkpoint", "reflect"],
        "assertions": {
            "checkpoint_save": True,
            "checkpoint_load": True,
            "reflect_metacognition": True,
        },
    },
    {
        "id": "Q5-branch-explore",
        "label": "Branch exploration + compare",
        "prompt": """你在做技术选型：GraphQL vs REST API 作为新项目的 API 层。

请严格按以下步骤操作：
1. 用 think 记录问题定义（thought #1）
2. 创建分支 "graphql-path"：用 think（设置 branchFromThought=1, branchId="graphql-path"）分析 GraphQL 的优劣势（至少 2 条 think）
3. 创建分支 "rest-path"：用 think（设置 branchFromThought=1, branchId="rest-path"）分析 REST 的优劣势（至少 2 条 think）
4. 用 branch list 查看两个分支
5. 用 branch compare 对比两个分支
6. 用 branch merge 给出最终结论

每条 think 都要带上 reasoningQuality 参数。""",
        "expected_tools": ["think", "branch"],
        "assertions": {
            "branch_list": True,
            "branch_compare": True,
            "branch_merge": True,
            "rq_used": True,
        },
    },
    {
        "id": "Q6-meta-cognition-deep",
        "label": "Full meta-cognition with quality variation",
        "prompt": """你在分析一个棘手的 production issue：数据库连接池泄漏。

请严格按以下步骤操作：
1. 用 strategize 选择策略
2. 用 think 进行至少 5 步推理，每步都必须包含 reasoningQuality 参数
   - 前 2 步设为 "high"（问题定义阶段，比较确定）
   - 第 3 步设为 "medium"（开始猜测根因）
   - 第 4 步设为 "low"（不确定的假设）
   - 第 5 步设为 "medium"（回到较确定的分析）
3. 用 reflect focus="meta-cognition" 获取推理质量分析
4. 观察返回的 metaCognition 对象中的 distribution、trend、weakSpots

所有 think 步骤都必须包含 reasoningQuality，这是本次测试的核心。""",
        "expected_tools": ["strategize", "think", "reflect"],
        "assertions": {
            "rq_all_present": True,
            "reflect_metacognition": True,
            "metacognition_has_distribution": True,
        },
    },
]


def run_claude_question(question):
    """Run a single Claude-driven scenario."""
    if os.path.exists(CHECKPOINT_DIR):
        shutil.rmtree(CHECKPOINT_DIR)
    os.makedirs(CHECKPOINT_DIR, exist_ok=True)

    mcp = MCPClient(BASE_DIR, env_extra={
        "MCP_DEEP_THINK_STRATEGY": "balanced",
        "MCP_DEEP_THINK_PERSIST_DIR": CHECKPOINT_DIR,
    })
    tools = mcp.list_tools()
    a_tools = mcp_to_anthropic_tools(tools)

    messages = [{"role": "user", "content": question["prompt"]}]
    trace = []
    final_text = ""
    turn = 0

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
                "turn": turn,
                "tool": tc["name"],
                "args": tc["input"],
                "response": resp_parsed,
            })

            tool_results.append({
                "type": "tool_result",
                "tool_use_id": tc["id"],
                "content": resp_text,
            })

        messages.append({"role": "user", "content": tool_results})

    mcp.close()

    # Evaluate assertions
    result = TestResult(f"Claude: {question['id']}")

    # Tool usage
    tool_names = [t["tool"] for t in trace]
    for expected in question.get("expected_tools", []):
        result.check(f"used {expected}", expected in tool_names,
                     f"tools used: {list(set(tool_names))}")

    asserts = question.get("assertions", {})

    if asserts.get("checkpoint_save"):
        cp_saves = [t for t in trace if t["tool"] == "checkpoint" and t["args"].get("operation") == "save"]
        result.check("checkpoint save called", len(cp_saves) > 0, f"count={len(cp_saves)}")

    if asserts.get("checkpoint_load"):
        cp_loads = [t for t in trace if t["tool"] == "checkpoint" and t["args"].get("operation") == "load"]
        result.check("checkpoint load called", len(cp_loads) > 0, f"count={len(cp_loads)}")

    if asserts.get("reflect_metacognition"):
        mc_reflects = [t for t in trace if t["tool"] == "reflect" and t["args"].get("focus") == "meta-cognition"]
        result.check("reflect meta-cognition called", len(mc_reflects) > 0)
        if mc_reflects:
            mc_data = mc_reflects[0].get("response", {}).get("metaCognition")
            result.check("metaCognition in response", mc_data is not None, f"got {type(mc_data)}")

    if asserts.get("branch_list"):
        bl = [t for t in trace if t["tool"] == "branch" and t["args"].get("operation") == "list"]
        result.check("branch list called", len(bl) > 0)

    if asserts.get("branch_compare"):
        bc = [t for t in trace if t["tool"] == "branch" and t["args"].get("operation") == "compare"]
        result.check("branch compare called", len(bc) > 0)

    if asserts.get("branch_merge"):
        bm = [t for t in trace if t["tool"] == "branch" and t["args"].get("operation") == "merge"]
        result.check("branch merge called", len(bm) > 0)

    if asserts.get("rq_used"):
        thinks = [t for t in trace if t["tool"] == "think"]
        rq_count = sum(1 for t in thinks if t["args"].get("reasoningQuality"))
        result.check("most thinks have rQ", rq_count >= len(thinks) * 0.5,
                     f"{rq_count}/{len(thinks)}")

    if asserts.get("rq_all_present"):
        thinks = [t for t in trace if t["tool"] == "think"]
        rq_count = sum(1 for t in thinks if t["args"].get("reasoningQuality"))
        result.check("all thinks have rQ", rq_count == len(thinks),
                     f"{rq_count}/{len(thinks)}")

    if asserts.get("metacognition_has_distribution"):
        mc_reflects = [t for t in trace if t["tool"] == "reflect" and t["args"].get("focus") == "meta-cognition"]
        if mc_reflects:
            mc_data = mc_reflects[0].get("response", {}).get("metaCognition", {})
            result.check("metaCognition.distribution exists",
                         "distribution" in (mc_data or {}),
                         f"keys={list((mc_data or {}).keys())}")
            result.check("metaCognition.trend exists",
                         "trend" in (mc_data or {}),
                         f"trend={mc_data.get('trend') if mc_data else 'N/A'}")

    return {
        "test_result": result,
        "question_id": question["id"],
        "turns": turn,
        "trace": trace,
        "final_text": final_text[:500],
        "tool_counts": {name: tool_names.count(name) for name in set(tool_names)},
    }


def run_part_b():
    """Run Claude-driven scenarios."""
    print("\n" + "=" * 60)
    print("  PART B: Claude-Driven Scenarios")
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
# Report
# ============================================================================
def generate_report(part_a_results, part_b_results, elapsed):
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    lines = [
        f"# E2E v5 — Gap Coverage Tests",
        f"",
        f"**Date**: {now}",
        f"**Server version**: 0.2.0 (Sprint 1 + fixes)",
        f"**Total time**: {elapsed:.0f}s",
        f"",
        f"---",
        f"",
        f"## Part A: Scripted Integration Tests",
        f"",
        f"| # | Scenario | Checks | Result |",
        f"|---|----------|--------|--------|",
    ]

    for i, r in enumerate(part_a_results):
        status = "✅ PASS" if r.passed else "❌ FAIL"
        lines.append(f"| S{i+1} | {r.name} | {r.summary} | {status} |")

    lines += ["", "### Details", ""]
    for r in part_a_results:
        lines.append(f"#### {r.name}")
        lines.append("")
        for label, ok, detail in r.checks:
            mark = "✅" if ok else "❌"
            lines.append(f"- {mark} {label}" + (f" — {detail}" if detail else ""))
        lines.append("")

    if part_b_results:
        lines += [
            "---",
            "",
            "## Part B: Claude-Driven Scenarios",
            f"",
            f"**Model**: {MODEL}",
            f"",
            f"| # | Scenario | Turns | Tools | Checks | Result |",
            f"|---|----------|-------|-------|--------|--------|",
        ]
        for r in part_b_results:
            tr = r["test_result"]
            status = "✅ PASS" if tr.passed else "❌ FAIL"
            tc_str = ", ".join(f"{k}={v}" for k, v in sorted(r["tool_counts"].items()))
            lines.append(f"| {r['question_id']} | {tr.name} | {r['turns']} | {tc_str} | {tr.summary} | {status} |")

        lines += ["", "### Details", ""]
        for r in part_b_results:
            tr = r["test_result"]
            lines.append(f"#### {tr.name}")
            lines.append(f"- **Turns**: {r['turns']}")
            lines.append(f"- **Tool calls**: {r['tool_counts']}")
            lines.append("")
            for label, ok, detail in tr.checks:
                mark = "✅" if ok else "❌"
                lines.append(f"- {mark} {label}" + (f" — {detail}" if detail else ""))
            lines.append("")

            # Trace summary
            lines.append("**Trace:**")
            lines.append("")
            lines.append("| Turn | Tool | Key Args |")
            lines.append("|------|------|----------|")
            for t in r["trace"]:
                args_short = ""
                if t["tool"] == "think":
                    a = t["args"]
                    parts = [f'#{a.get("thoughtNumber","?")}/{a.get("totalThoughts","?")}']
                    if a.get("reasoningQuality"):
                        parts.append(f'rq={a["reasoningQuality"]}')
                    if a.get("stage"):
                        parts.append(f'stg={a["stage"]}')
                    if a.get("branchId"):
                        parts.append(f'branch={a["branchId"]}')
                    args_short = ", ".join(parts)
                elif t["tool"] == "strategize":
                    a = t["args"]
                    args_short = f'{a.get("operation", a.get("action","?"))} {a.get("strategy","")}'.strip()
                elif t["tool"] == "reflect":
                    args_short = f'focus={t["args"].get("focus","all")}'
                elif t["tool"] == "checkpoint":
                    a = t["args"]
                    args_short = f'{a.get("operation","?")} {a.get("name","")}'.strip()
                elif t["tool"] == "branch":
                    a = t["args"]
                    args_short = f'{a.get("operation","?")}'
                    if a.get("branchA"):
                        args_short += f' {a["branchA"]} vs {a.get("branchB","?")}'
                else:
                    args_short = json.dumps(t["args"], ensure_ascii=False)[:60]
                args_short = args_short.replace("|", "\\|")
                lines.append(f"| {t['turn']} | {t['tool']} | {args_short} |")
            lines.append("")

    # Final summary
    all_results = part_a_results + [r["test_result"] for r in part_b_results]
    total = len(all_results)
    passed = sum(1 for r in all_results if r.passed)
    lines += [
        "---",
        "",
        "## Summary",
        "",
        f"**{passed}/{total} scenarios passed**",
        "",
    ]
    if passed < total:
        failed = [r.name for r in all_results if not r.passed]
        lines.append(f"Failed: {', '.join(failed)}")

    return "\n".join(lines)


# ============================================================================
# Main
# ============================================================================
def main():
    run_claude = "--claude" in sys.argv

    print("🧪 E2E v5 — Gap Coverage Tests")
    print(f"   Part A: Scripted integration (6 scenarios)")
    print(f"   Part B: Claude-driven {'(3 scenarios)' if run_claude else '(skipped, use --claude to run)'}")
    print(f"   Time: {datetime.datetime.now().strftime('%Y-%m-%d %H:%M')}")

    t0 = time.time()

    # Part A
    part_a = run_part_a()

    # Part B (optional)
    part_b = []
    if run_claude:
        part_b = run_part_b()

    elapsed = time.time() - t0

    # Summary
    print("\n" + "=" * 60)
    print("  FINAL SUMMARY")
    print("=" * 60)

    all_tests = part_a + [r["test_result"] for r in part_b]
    total_checks = sum(len(t.checks) for t in all_tests)
    passed_checks = sum(sum(1 for _, ok, _ in t.checks if ok) for t in all_tests)

    for t in all_tests:
        mark = "✅" if t.passed else "❌"
        print(f"  {mark} {t.name} ({t.summary})")

    print(f"\n  Total: {passed_checks}/{total_checks} checks passed across {len(all_tests)} scenarios")
    print(f"  Time: {elapsed:.1f}s")

    # Save report
    report = generate_report(part_a, part_b, elapsed)
    report_path = os.path.join(BASE_DIR, "e2e-v5.md")
    with open(report_path, "w") as f:
        f.write(report)
    print(f"\n  📄 Report → {report_path}")

    # Save raw data
    raw = {
        "part_a": [{"name": r.name, "passed": r.passed, "checks": r.checks} for r in part_a],
        "part_b": [{
            "question_id": r["question_id"],
            "turns": r["turns"],
            "tool_counts": r["tool_counts"],
            "trace": r["trace"],
            "final_text": r["final_text"],
            "checks": r["test_result"].checks,
            "passed": r["test_result"].passed,
        } for r in part_b],
    }
    raw_path = os.path.join(BASE_DIR, "e2e-v5-raw.json")
    with open(raw_path, "w") as f:
        json.dump(raw, f, indent=2, ensure_ascii=False, default=str)
    print(f"  💾 Raw data → {raw_path}")

    sys.exit(0 if all(t.passed for t in all_tests) else 1)


if __name__ == "__main__":
    main()
