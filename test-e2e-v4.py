#!/usr/bin/env python3
"""
E2E v4: Comprehensive A/B test — ORIGINAL vs ENHANCED mcp-deep-think
- 3 diverse questions
- Full tool call traces (args + responses)
- Claude final answers captured
- Metrics: turns, rq adoption, stage flow, reflect usage
- Outputs: e2e-v4-raw.json + e2e-v4.md
"""
import subprocess, json, sys, os, time, threading, datetime
import http.client, urllib.parse

# --- Config ---
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ORIG_DIR = os.path.join(os.path.dirname(BASE_DIR), "mcp-deep-think-orig-clean")
ENHANCED_DIR = BASE_DIR

ANTHROPIC_BASE = "https://aicore-llm-proxy.internal.cfapps.eu12.hana.ondemand.com/anthropic"
with open(os.path.expanduser("~/.nanobot/config.json")) as f:
    ANTHROPIC_KEY = json.load(f)["providers"]["anthropic"]["apiKey"]

MODEL = "claude-sonnet-4-20250514"
MAX_TURNS = 15
MAX_TOKENS = 4096

QUESTIONS = [
    {
        "id": "Q1-cache-selection",
        "label": "Redis vs Memcached 技术选型",
        "prompt": "你正在设计一个高并发电商平台的缓存层，需要在 Redis 和 Memcached 之间做技术选型。请用 strategize 选择合适的思考策略，然后用 think 系统性地分析并给出推荐。最后用 reflect 总结你的分析质量。",
    },
    {
        "id": "Q2-api-latency",
        "label": "API 延迟诊断",
        "prompt": "生产环境的订单API (POST /api/orders) P99延迟从50ms飙升到800ms，但CPU/内存正常。请用 strategize 选策略，然后用 think 做根因分析，用 reflect 回顾推理质量。",
    },
    {
        "id": "Q3-arch-decision",
        "label": "微服务 vs 单体架构",
        "prompt": "一个 5 人创业团队要重构他们的单体 Django 应用（日活 5000），CTO 想迁移到微服务。请用 strategize 选策略，然后用 think 分析利弊，用 reflect 检查推理是否有盲点。",
    },
]

# --- Anthropic API ---
def api_call(messages, tools):
    url = urllib.parse.urlparse(ANTHROPIC_BASE)
    conn = http.client.HTTPSConnection(url.hostname, url.port or 443, timeout=120)
    body = json.dumps({
        "model": MODEL,
        "max_tokens": MAX_TOKENS,
        "messages": messages,
        "tools": tools,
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

# --- MCP stdio client (newline-delimited JSON) ---
class MCPClient:
    def __init__(self, server_dir):
        self.server_dir = server_dir
        self.proc = subprocess.Popen(
            ["node", f"{server_dir}/dist/index.js"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env={**os.environ, "MCP_DEEP_THINK_STRATEGY": "balanced"})
        self._stderr_buf = []
        threading.Thread(target=self._drain_stderr, daemon=True).start()
        time.sleep(0.4)
        self._id = 0
        self._init_handshake()

    def _drain_stderr(self):
        for line in self.proc.stderr:
            self._stderr_buf.append(line.decode().strip())

    def _next_id(self):
        self._id += 1
        return self._id

    def _send(self, obj):
        self.proc.stdin.write((json.dumps(obj) + "\n").encode())
        self.proc.stdin.flush()

    def _read(self, timeout=30):
        import select
        ready, _, _ = select.select([self.proc.stdout], [], [], timeout)
        if not ready:
            raise TimeoutError("MCP read timeout")
        line = self.proc.stdout.readline()
        if not line:
            raise EOFError("MCP process closed stdout")
        return json.loads(line)

    def _init_handshake(self):
        self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "initialize", "params": {
            "protocolVersion": "2025-03-26", "capabilities": {},
            "clientInfo": {"name": "e2e-v4", "version": "1"}}})
        r = self._read()
        self.server_info = r["result"]["serverInfo"]
        self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        time.sleep(0.2)

    def list_tools(self):
        self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "tools/list"})
        return self._read()["result"]["tools"]

    def call_tool(self, name, args):
        self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "tools/call",
                     "params": {"name": name, "arguments": args}})
        return self._read(timeout=15)["result"]

    def close(self):
        try:
            self.proc.terminate()
            self.proc.wait(timeout=5)
        except:
            self.proc.kill()

def mcp_to_anthropic_tools(mcp_tools):
    out = []
    for t in mcp_tools:
        schema = t.get("inputSchema", {"type": "object"})
        if "type" not in schema:
            schema["type"] = "object"
        out.append({"name": t["name"], "description": t.get("description", ""), "input_schema": schema})
    return out

# --- Run a single question ---
def run_question(label, server_dir, question):
    mcp = MCPClient(server_dir)
    tools = mcp.list_tools()
    a_tools = mcp_to_anthropic_tools(tools)

    messages = [{"role": "user", "content": question["prompt"]}]
    trace = []  # list of {turn, role, tool_name, args_summary, response_summary, feedback}
    final_text = ""
    t0 = time.time()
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
                result = mcp.call_tool(tc["name"], tc["input"])
                resp_text = result["content"][0]["text"] if result.get("content") else "{}"
            except Exception as e:
                resp_text = json.dumps({"error": str(e)})

            # Parse response for trace
            try:
                resp_parsed = json.loads(resp_text)
            except:
                resp_parsed = {"raw": resp_text[:500]}

            # Extract key info for trace
            entry = {
                "turn": turn,
                "tool": tc["name"],
                "args": {},
                "response_highlights": {},
            }

            # Capture important args per tool
            inp = tc["input"]
            if tc["name"] == "think":
                entry["args"] = {
                    "thoughtNumber": inp.get("thoughtNumber"),
                    "totalThoughts": inp.get("totalThoughts"),
                    "confidence": inp.get("confidence"),
                    "reasoningQuality": inp.get("reasoningQuality"),
                    "stage": inp.get("stage"),
                    "tags": inp.get("tags"),
                    "thought_preview": inp.get("thought", "")[:120],
                }
                entry["response_highlights"] = {
                    "feedback": resp_parsed.get("feedback", []),
                    "stageGuidance": resp_parsed.get("stageGuidance"),
                }
            elif tc["name"] == "strategize":
                entry["args"] = {
                    "action": inp.get("action"),
                    "strategy": inp.get("strategy"),
                    "problem": inp.get("problem", "")[:100] if inp.get("problem") else None,
                }
                if inp.get("action") == "set":
                    entry["response_highlights"] = {
                        "strategy": resp_parsed.get("strategy"),
                        "stages": resp_parsed.get("stages"),
                        "currentStage": resp_parsed.get("currentStage"),
                    }
                else:
                    entry["response_highlights"] = {
                        "strategies": [s.get("name") for s in resp_parsed.get("strategies", [])],
                    }
            elif tc["name"] == "reflect":
                entry["args"] = {
                    "focus": inp.get("focus"),
                }
                entry["response_highlights"] = {
                    "summary_preview": resp_parsed.get("summary", "")[:200] if isinstance(resp_parsed.get("summary"), str) else None,
                    "metaCognition": resp_parsed.get("metaCognition"),
                    "qualityDistribution": resp_parsed.get("qualityDistribution"),
                }
            elif tc["name"] == "branch":
                entry["args"] = {"branchId": inp.get("branchId")}
            elif tc["name"] == "checkpoint":
                entry["args"] = {"label": inp.get("label")}

            trace.append(entry)
            tool_results.append({"type": "tool_result", "tool_use_id": tc["id"], "content": resp_text})

        messages.append({"role": "user", "content": tool_results})

    elapsed = time.time() - t0
    mcp.close()

    # Metrics
    think_calls = [t for t in trace if t["tool"] == "think"]
    rq_used = sum(1 for t in think_calls if t["args"].get("reasoningQuality"))
    stage_used = sum(1 for t in think_calls if t["args"].get("stage"))
    reflect_calls = [t for t in trace if t["tool"] == "reflect"]
    strategize_calls = [t for t in trace if t["tool"] == "strategize"]
    set_calls = [t for t in strategize_calls if t["args"].get("action") == "set"]

    return {
        "question_id": question["id"],
        "question_label": question["label"],
        "variant": label,
        "tools_available": [t["name"] for t in tools],
        "turns": turn,
        "elapsed_sec": round(elapsed, 1),
        "trace": trace,
        "final_answer_preview": final_text[:800],
        "metrics": {
            "total_tool_calls": len(trace),
            "think_calls": len(think_calls),
            "rq_used": rq_used,
            "rq_total": len(think_calls),
            "rq_values": [t["args"].get("reasoningQuality") for t in think_calls],
            "stage_used": stage_used,
            "stage_values": [t["args"].get("stage") for t in think_calls],
            "reflect_calls": len(reflect_calls),
            "reflect_focuses": [t["args"].get("focus") for t in reflect_calls],
            "strategize_calls": len(strategize_calls),
            "strategy_set": [t["args"].get("strategy") for t in set_calls],
            "has_stage_flow": any(t["response_highlights"].get("stages") for t in set_calls),
            "has_meta_cognition": any(t["response_highlights"].get("metaCognition") for t in reflect_calls),
            "has_quality_distribution": any(t["response_highlights"].get("qualityDistribution") for t in reflect_calls),
        },
    }

# --- Format Markdown ---
def format_markdown(all_results):
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")
    lines = [
        f"# E2E Test v4 — mcp-deep-think Sprint 1",
        f"",
        f"**Date**: {now}",
        f"**Model**: {MODEL}",
        f"**Questions**: {len(QUESTIONS)}",
        f"**Variants**: ORIGINAL (621598f) vs ENHANCED (Sprint 1: stage flow + reasoningQuality)",
        f"",
        f"---",
        f"",
        f"## Summary",
        f"",
        f"| Question | Variant | Turns | Think | rQ Used | Stage Used | Reflect | Time |",
        f"|----------|---------|-------|-------|---------|------------|---------|------|",
    ]

    for r in all_results:
        m = r["metrics"]
        rq_pct = f'{m["rq_used"]}/{m["rq_total"]}' if m["rq_total"] > 0 else "—"
        stg_pct = f'{m["stage_used"]}/{m["think_calls"]}' if m["think_calls"] > 0 else "—"
        lines.append(
            f'| {r["question_label"]} | **{r["variant"]}** | {r["turns"]} | '
            f'{m["think_calls"]} | {rq_pct} | {stg_pct} | {m["reflect_calls"]} | {r["elapsed_sec"]}s |'
        )

    # Feature comparison
    lines += ["", "### Feature Adoption", ""]
    lines += ["| Feature | ORIGINAL | ENHANCED | Δ |", "|---------|----------|----------|---|"]

    # Aggregate by variant
    by_var = {}
    for r in all_results:
        v = r["variant"]
        if v not in by_var:
            by_var[v] = {"rq": 0, "rq_t": 0, "stg": 0, "stg_t": 0, "refl": 0,
                         "sf": 0, "mc": 0, "qd": 0, "questions": 0}
        m = r["metrics"]
        by_var[v]["rq"] += m["rq_used"]
        by_var[v]["rq_t"] += m["rq_total"]
        by_var[v]["stg"] += m["stage_used"]
        by_var[v]["stg_t"] += m["think_calls"]
        by_var[v]["refl"] += m["reflect_calls"]
        by_var[v]["sf"] += 1 if m["has_stage_flow"] else 0
        by_var[v]["mc"] += 1 if m["has_meta_cognition"] else 0
        by_var[v]["qd"] += 1 if m["has_quality_distribution"] else 0
        by_var[v]["questions"] += 1

    o = by_var.get("ORIGINAL", {"rq":0,"rq_t":0,"stg":0,"stg_t":0,"refl":0,"sf":0,"mc":0,"qd":0,"questions":0})
    e = by_var.get("ENHANCED", {"rq":0,"rq_t":0,"stg":0,"stg_t":0,"refl":0,"sf":0,"mc":0,"qd":0,"questions":0})

    def pct(n, t):
        return f"{n}/{t} ({n*100//t}%)" if t > 0 else "—"

    lines.append(f'| reasoningQuality | {pct(o["rq"],o["rq_t"])} | {pct(e["rq"],e["rq_t"])} | {"🟢" if e["rq"]>o["rq"] else "⚪"} |')
    lines.append(f'| stage param | {pct(o["stg"],o["stg_t"])} | {pct(e["stg"],e["stg_t"])} | {"🟢" if e["stg"]>o["stg"] else "⚪"} |')
    lines.append(f'| reflect calls | {o["refl"]} | {e["refl"]} | {"🟢" if e["refl"]>o["refl"] else "⚪"} |')
    lines.append(f'| stage flow (strategize) | {o["sf"]}/{o["questions"]} | {e["sf"]}/{e["questions"]} | {"🟢" if e["sf"]>o["sf"] else "⚪"} |')
    lines.append(f'| meta-cognition (reflect) | {o["mc"]}/{o["questions"]} | {e["mc"]}/{e["questions"]} | {"🟢" if e["mc"]>o["mc"] else "⚪"} |')
    lines.append(f'| quality distribution | {o["qd"]}/{o["questions"]} | {e["qd"]}/{e["questions"]} | {"🟢" if e["qd"]>o["qd"] else "⚪"} |')

    # Detailed per-question
    lines += ["", "---", ""]
    for q in QUESTIONS:
        lines += [f"## {q['id']}: {q['label']}", ""]
        lines += [f"> {q['prompt']}", ""]

        q_results = [r for r in all_results if r["question_id"] == q["id"]]
        for r in q_results:
            m = r["metrics"]
            lines += [f"### {r['variant']}", ""]
            lines += [f"- **Turns**: {r['turns']}, **Time**: {r['elapsed_sec']}s"]
            lines += [f"- **Tools**: {r['tools_available']}"]
            if m["strategy_set"]:
                lines += [f"- **Strategy chosen**: {', '.join(str(s) for s in m['strategy_set'])}"]
            if m["has_stage_flow"]:
                lines += [f"- **Stage flow**: ✅ active"]
            lines += [f"- **rQ adoption**: {pct(m['rq_used'], m['rq_total'])}  values={m['rq_values']}"]
            lines += [f"- **Stage adoption**: {pct(m['stage_used'], m['think_calls'])}  values={m['stage_values']}"]
            lines += [f"- **Reflect**: {m['reflect_calls']} calls, focuses={m['reflect_focuses']}"]
            if m["has_meta_cognition"]:
                lines += [f"- **Meta-cognition**: ✅"]
            if m["has_quality_distribution"]:
                lines += [f"- **Quality distribution**: ✅"]
            lines += [""]

            # Trace table
            lines += ["#### Tool Call Trace", ""]
            lines += ["| Turn | Tool | Key Args | Feedback / Highlights |", "|------|------|----------|----------------------|"]
            for t in r["trace"]:
                args_str = ""
                if t["tool"] == "think":
                    a = t["args"]
                    parts = [f'#{a["thoughtNumber"]}/{a["totalThoughts"]}']
                    if a.get("reasoningQuality"):
                        parts.append(f'rq={a["reasoningQuality"]}')
                    if a.get("stage"):
                        parts.append(f'stage="{a["stage"]}"')
                    if a.get("confidence"):
                        parts.append(f'conf={a["confidence"]}')
                    if a.get("tags"):
                        parts.append(f'tags={a["tags"]}')
                    args_str = ", ".join(parts)
                elif t["tool"] == "strategize":
                    a = t["args"]
                    if a.get("action") == "set":
                        args_str = f'set → {a.get("strategy")}'
                    else:
                        args_str = f'{a.get("action","list")}'
                elif t["tool"] == "reflect":
                    args_str = f'focus={t["args"].get("focus","default")}'
                else:
                    args_str = json.dumps(t["args"], ensure_ascii=False)[:80]

                hl = t["response_highlights"]
                hl_str = ""
                if t["tool"] == "think":
                    fb = hl.get("feedback", [])
                    if fb:
                        hl_str = "; ".join(f[:60] for f in fb)
                    sg = hl.get("stageGuidance")
                    if sg:
                        hl_str += f' stage→{sg.get("currentStage","?")}'
                elif t["tool"] == "strategize":
                    if hl.get("stages"):
                        hl_str = f'stages={[s.get("name","?") if isinstance(s,dict) else s for s in hl["stages"]]}'
                    elif hl.get("strategies"):
                        hl_str = f'{len(hl["strategies"])} strategies'
                elif t["tool"] == "reflect":
                    if hl.get("metaCognition"):
                        mc = hl["metaCognition"]
                        hl_str = f'meta: trend={mc.get("qualityTrend","?")}'
                    if hl.get("qualityDistribution"):
                        hl_str += f' dist={hl["qualityDistribution"]}'

                # Escape pipes in markdown
                args_str = args_str.replace("|", "\\|")
                hl_str = hl_str.replace("|", "\\|")
                lines.append(f'| {t["turn"]} | {t["tool"]} | {args_str} | {hl_str} |')

            lines += [""]

            # Final answer preview
            if r["final_answer_preview"]:
                lines += ["#### Claude's Final Answer (preview)", ""]
                # Truncate and escape
                preview = r["final_answer_preview"][:600].replace("\n", "\n> ")
                lines += [f"> {preview}", ""]
                if len(r["final_answer_preview"]) > 600:
                    lines += [f"*(truncated, full text in e2e-v4-raw.json)*", ""]

        lines += ["---", ""]

    return "\n".join(lines)

# --- Main ---
def main():
    print(f"🧪 E2E v4 — Comprehensive A/B Test")
    print(f"   Model: {MODEL}")
    print(f"   Questions: {len(QUESTIONS)}")
    print(f"   Time: {datetime.datetime.now().strftime('%Y-%m-%d %H:%M')}")
    print()

    all_results = []

    for qi, q in enumerate(QUESTIONS):
        print(f"━━━ Q{qi+1}/{len(QUESTIONS)}: {q['label']} ━━━")

        # ORIGINAL
        print(f"  ▶ ORIGINAL ...", flush=True)
        try:
            r_orig = run_question("ORIGINAL", ORIG_DIR, q)
            m = r_orig["metrics"]
            print(f"    ✅ {r_orig['turns']} turns, think={m['think_calls']}, rq={m['rq_used']}/{m['rq_total']}, reflect={m['reflect_calls']}, {r_orig['elapsed_sec']}s")
            all_results.append(r_orig)
        except Exception as ex:
            print(f"    ❌ {ex}")
            import traceback; traceback.print_exc()

        # ENHANCED
        print(f"  ▶ ENHANCED ...", flush=True)
        try:
            r_enh = run_question("ENHANCED", ENHANCED_DIR, q)
            m = r_enh["metrics"]
            print(f"    ✅ {r_enh['turns']} turns, think={m['think_calls']}, rq={m['rq_used']}/{m['rq_total']}, reflect={m['reflect_calls']}, {r_enh['elapsed_sec']}s")
            all_results.append(r_enh)
        except Exception as ex:
            print(f"    ❌ {ex}")
            import traceback; traceback.print_exc()

        print()

    # Save raw JSON
    raw_path = os.path.join(BASE_DIR, "e2e-v4-raw.json")
    with open(raw_path, "w") as f:
        json.dump(all_results, f, indent=2, ensure_ascii=False)
    print(f"💾 Raw data → {raw_path}")

    # Generate markdown
    md = format_markdown(all_results)
    md_path = os.path.join(BASE_DIR, "e2e-v4.md")
    with open(md_path, "w") as f:
        f.write(md)
    print(f"📄 Report  → {md_path}")

    # Quick summary
    print(f"\n{'='*50}")
    print(f"  QUICK SUMMARY")
    print(f"{'='*50}")
    for r in all_results:
        m = r["metrics"]
        rq = f'{m["rq_used"]}/{m["rq_total"]}' if m["rq_total"] else "—"
        print(f"  {r['variant']:10s} | {r['question_id']:20s} | turns={r['turns']:2d} | think={m['think_calls']} | rq={rq:5s} | refl={m['reflect_calls']}")

if __name__ == "__main__":
    main()
