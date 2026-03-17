#!/usr/bin/env python3
"""
A/B comparison: original vs Sprint 1 enhanced mcp-deep-think.

Tests the MCP server directly — sends think/reflect/strategize calls,
compares what information the server returns to the LLM.
"""
import subprocess, json, sys, os, time

def create_server(cwd):
    proc = subprocess.Popen(
        ["node", "dist/index.js"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        cwd=cwd
    )
    # Initialize
    send(proc, {"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-03-26","capabilities":{},
        "clientInfo":{"name":"test","version":"0.1"}
    }})
    recv(proc)
    send(proc, {"jsonrpc":"2.0","method":"notifications/initialized"})
    return proc

def send(proc, msg):
    proc.stdin.write((json.dumps(msg) + "\n").encode())
    proc.stdin.flush()

def recv(proc):
    line = proc.stdout.readline().decode().strip()
    while not line:
        line = proc.stdout.readline().decode().strip()
    return json.loads(line)

def call(proc, name, args, call_id):
    send(proc, {"jsonrpc":"2.0","id":call_id,"method":"tools/call",
                "params":{"name":name,"arguments":args}})
    resp = recv(proc)
    text = resp.get("result",{}).get("content",[{}])[0].get("text","")
    try:
        return json.loads(text)
    except:
        return {"raw": text}

def run_scenario(proc, label, steps):
    """Run a sequence of tool calls, return all results."""
    results = []
    for i, (tool, args) in enumerate(steps):
        r = call(proc, tool, args, 100 + i)
        results.append((tool, args, r))
    return results

def fmt_result(tool, args, r):
    """Format a single result for display."""
    lines = []
    if tool == "think":
        stage = r.get("currentStage", "N/A")
        progress = r.get("stageProgress", "N/A")
        feedback = r.get("feedback", [])
        next_stages = r.get("nextValidStages", "N/A")
        rq = r.get("reasoningQuality", "N/A")
        lines.append(f"    stage={stage}  progress={progress}  rq={rq}")
        if next_stages != "N/A":
            lines.append(f"    nextStages={next_stages}")
        if feedback:
            for f in feedback[:2]:
                lines.append(f"    feedback: {f[:100]}")
    elif tool == "reflect":
        summary = r.get("summary", "")
        lines.append(f"    summary: {summary[:150]}")
        for s in r.get("suggestions", [])[:3]:
            lines.append(f"    → {s[:120]}")
        # meta-cognition specific
        if "qualityDistribution" in r:
            lines.append(f"    qualityDist: {r['qualityDistribution']}")
        if "qualityTrend" in r:
            lines.append(f"    qualityTrend: {r['qualityTrend']}")
        if "weakestStage" in r:
            lines.append(f"    weakestStage: {r['weakestStage']}")
    elif tool == "strategize":
        if "activated" in r:
            lines.append(f"    activated: {r['activated']}")
            sf = r.get("stageFlow")
            if sf:
                lines.append(f"    stageFlow: {sf.get('stages', [])[:4]}...")
            else:
                lines.append(f"    stageFlow: N/A")
        elif "strategies" in r:
            for s in r["strategies"][:3]:
                hsf = s.get("hasStageFlow", "N/A")
                lines.append(f"    {s['name']}: hasStageFlow={hsf}")
            lines.append(f"    ... ({len(r['strategies'])} total)")
    else:
        lines.append(f"    {json.dumps(r)[:200]}")
    return "\n".join(lines)

# ================================================================
# Test scenarios
# ================================================================

SCENARIOS = [
    {
        "name": "场景1: 策略引导 — first-principles 分析",
        "desc": "设置 first-principles 策略后，按阶段推理一个问题",
        "steps": [
            ("strategize", {"operation":"set","strategy":"first-principles"}),
            ("think", {"thought":"Why is our API so slow? Users complain about 3s latency.","thoughtNumber":1,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"identify_problem","reasoningQuality":"high","confidence":0.8}),
            ("think", {"thought":"Assumptions: 1) DB queries are the bottleneck 2) Network is fine 3) Code is optimized","thoughtNumber":2,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"list_assumptions","reasoningQuality":"high","confidence":0.7}),
            ("think", {"thought":"Challenge: Actually we never profiled — DB might NOT be the issue. What if it's serialization?","thoughtNumber":3,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"challenge_assumptions","reasoningQuality":"medium","confidence":0.5}),
            ("reflect", {"focus":"all"}),
        ]
    },
    {
        "name": "场景2: 质量下降检测",
        "desc": "模拟推理质量从 high 下降到 low，观察 reflect 是否发现趋势",
        "steps": [
            ("think", {"thought":"Clear problem statement: need to choose between Redis and Memcached","thoughtNumber":1,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"high","confidence":0.9,"tags":["architecture","caching"]}),
            ("think", {"thought":"Redis supports data structures, persistence, pub/sub. Memcached is simpler, multi-threaded.","thoughtNumber":2,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"high","confidence":0.85,"tags":["comparison"]}),
            ("think", {"thought":"Hmm maybe we should just use what everyone else uses","thoughtNumber":3,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"medium","confidence":0.5}),
            ("think", {"thought":"I guess Redis is fine","thoughtNumber":4,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"low","confidence":0.3}),
            ("reflect", {"focus":"meta-cognition"}),
            ("reflect", {"focus":"patterns"}),
        ]
    },
    {
        "name": "场景3: 无策略 — 自由推理 (向后兼容)",
        "desc": "不设策略、不传 stage/reasoningQuality，验证原版行为保持不变",
        "steps": [
            ("think", {"thought":"Should we use microservices or monolith?","thoughtNumber":1,"totalThoughts":4,"nextThoughtNeeded":True,"confidence":0.6}),
            ("think", {"thought":"Team is small (3 devs), product is early stage","thoughtNumber":2,"totalThoughts":4,"nextThoughtNeeded":True,"confidence":0.7}),
            ("think", {"thought":"Monolith is simpler to start, can extract services later","thoughtNumber":3,"totalThoughts":4,"nextThoughtNeeded":True,"confidence":0.8}),
            ("think", {"thought":"Decision: start monolith, design with clear module boundaries","thoughtNumber":4,"totalThoughts":4,"nextThoughtNeeded":False,"confidence":0.85}),
            ("reflect", {"focus":"all"}),
        ]
    },
    {
        "name": "场景4: strategize list 对比",
        "desc": "查看策略列表——原版 vs 增强版返回的信息量",
        "steps": [
            ("strategize", {"operation":"list"}),
        ]
    },
]

def main():
    orig_dir = os.path.join(os.getcwd(), "tmp/mcp-deep-think-orig")
    enhanced_dir = os.path.join(os.getcwd(), "tmp/mcp-deep-think")

    # Build original version
    print("Building original version...")
    os.system(f"cd {enhanced_dir} && git stash -q 2>/dev/null; git checkout 621598f -q 2>/dev/null")
    os.system(f"cd {enhanced_dir} && npx tsc 2>/dev/null")

    # Copy dist to orig
    os.system(f"rm -rf {orig_dir} && cp -r {enhanced_dir} {orig_dir}")

    # Build enhanced version
    print("Building enhanced version...")
    os.system(f"cd {enhanced_dir} && git checkout main -q 2>/dev/null; git stash pop -q 2>/dev/null")
    os.system(f"cd {enhanced_dir} && npx tsc 2>/dev/null")

    for scenario in SCENARIOS:
        print()
        print("=" * 70)
        print(f"  {scenario['name']}")
        print(f"  {scenario['desc']}")
        print("=" * 70)

        # Remove stage/reasoningQuality from args for original (it doesn't know these fields)
        orig_steps = []
        for tool, args in scenario["steps"]:
            clean_args = {k:v for k,v in args.items() if k not in ("stage","reasoningQuality")}
            orig_steps.append((tool, clean_args))

        # Run original
        proc_orig = create_server(orig_dir)
        orig_results = run_scenario(proc_orig, "original", orig_steps)
        proc_orig.terminate()

        # Run enhanced
        proc_enh = create_server(enhanced_dir)
        enh_results = run_scenario(proc_enh, "enhanced", scenario["steps"])
        proc_enh.terminate()

        # Print side by side
        for i, ((t1,a1,r1), (t2,a2,r2)) in enumerate(zip(orig_results, enh_results)):
            print(f"\n  Step {i+1}: {t1}({', '.join(f'{k}={repr(v)[:30]}' for k,v in a2.items() if k in ('operation','strategy','focus','thought','stage','reasoningQuality'))})")
            print(f"  {'─'*30} Original {'─'*30}")
            print(fmt_result(t1, a1, r1))
            print(f"  {'─'*28} Enhanced (S1) {'─'*28}")
            print(fmt_result(t2, a2, r2))

    print("\n" + "=" * 70)
    print("  COMPARISON COMPLETE")
    print("=" * 70)

if __name__ == "__main__":
    main()
