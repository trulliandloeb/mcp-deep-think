#!/usr/bin/env python3
"""Full raw output comparison: original vs Sprint 1 enhanced mcp-deep-think."""
import subprocess, json, sys, os

def create_server(cwd):
    proc = subprocess.Popen(
        ["node", "dist/index.js"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        cwd=cwd
    )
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
        return {"_raw": text}

SCENARIOS = [
    {
        "name": "场景1: first-principles 策略引导分析 API 延迟问题",
        "steps": [
            ("strategize", {"operation":"set","strategy":"first-principles"}),
            ("think", {"thought":"Why is our API so slow? Users complain about 3s latency.","thoughtNumber":1,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"identify_problem","reasoningQuality":"high","confidence":0.8}),
            ("think", {"thought":"Assumptions: 1) DB queries are the bottleneck 2) Network is fine 3) Code is optimized","thoughtNumber":2,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"list_assumptions","reasoningQuality":"high","confidence":0.7}),
            ("think", {"thought":"Challenge: Actually we never profiled — DB might NOT be the issue. What if it's serialization?","thoughtNumber":3,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"challenge_assumptions","reasoningQuality":"medium","confidence":0.5}),
            ("reflect", {"focus":"all"}),
        ]
    },
    {
        "name": "场景2: 推理质量从 high 逐步下降到 low（Redis vs Memcached 选型）",
        "steps": [
            ("think", {"thought":"Clear problem statement: need to choose between Redis and Memcached for our caching layer","thoughtNumber":1,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"high","confidence":0.9,"tags":["architecture","caching"]}),
            ("think", {"thought":"Redis supports data structures, persistence, pub/sub. Memcached is simpler, multi-threaded, pure cache.","thoughtNumber":2,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"high","confidence":0.85,"tags":["comparison"]}),
            ("think", {"thought":"Hmm maybe we should just use what everyone else uses","thoughtNumber":3,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"medium","confidence":0.5}),
            ("think", {"thought":"I guess Redis is fine","thoughtNumber":4,"totalThoughts":6,"nextThoughtNeeded":True,"reasoningQuality":"low","confidence":0.3}),
            ("reflect", {"focus":"meta-cognition"}),
        ]
    },
    {
        "name": "场景3: 无策略自由推理（微服务 vs 单体）— 向后兼容测试",
        "steps": [
            ("think", {"thought":"Should we use microservices or monolith for our new project?","thoughtNumber":1,"totalThoughts":4,"nextThoughtNeeded":True,"confidence":0.6}),
            ("think", {"thought":"Team is small (3 devs), product is early stage, need to iterate fast","thoughtNumber":2,"totalThoughts":4,"nextThoughtNeeded":True,"confidence":0.7}),
            ("think", {"thought":"Monolith is simpler to start with, can extract services later when needed","thoughtNumber":3,"totalThoughts":4,"nextThoughtNeeded":True,"confidence":0.8}),
            ("think", {"thought":"Decision: start monolith, design with clear module boundaries for future extraction","thoughtNumber":4,"totalThoughts":4,"nextThoughtNeeded":False,"confidence":0.85}),
            ("reflect", {"focus":"all"}),
        ]
    },
    {
        "name": "场景4: strategize list — 策略列表信息量对比",
        "steps": [
            ("strategize", {"operation":"list"}),
        ]
    },
]

def main():
    enhanced_dir = os.path.join(os.getcwd(), "tmp/mcp-deep-think")
    orig_dir = os.path.join(os.getcwd(), "tmp/mcp-deep-think-orig")

    # Build original
    print("Building original version (621598f)...", file=sys.stderr)
    os.system(f"cd {enhanced_dir} && git checkout 621598f -q 2>/dev/null && npx tsc 2>/dev/null")
    os.system(f"rm -rf {orig_dir} && cp -r {enhanced_dir} {orig_dir}")

    # Build enhanced
    print("Building enhanced version (main)...", file=sys.stderr)
    os.system(f"cd {enhanced_dir} && git checkout main -q 2>/dev/null && npx tsc 2>/dev/null")

    output = []

    for si, scenario in enumerate(SCENARIOS):
        output.append(f"\n{'='*72}")
        output.append(f"  {scenario['name']}")
        output.append(f"{'='*72}")

        # Strip enhanced-only fields for original
        orig_steps = []
        for tool, args in scenario["steps"]:
            clean = {k:v for k,v in args.items() if k not in ("stage","reasoningQuality")}
            orig_steps.append((tool, clean))

        # Run both
        proc_o = create_server(orig_dir)
        proc_e = create_server(enhanced_dir)

        orig_results = []
        enh_results = []
        for i, ((to, ao), (te, ae)) in enumerate(zip(orig_steps, scenario["steps"])):
            orig_results.append(call(proc_o, to, ao, 100+i))
            enh_results.append(call(proc_e, te, ae, 100+i))

        proc_o.terminate()
        proc_e.terminate()

        for i, ((tool, args_e), ro, re_) in enumerate(zip(scenario["steps"], orig_results, enh_results)):
            # Show the input
            output.append(f"\n┌─ Step {i+1}: {tool}")
            output.append(f"│  Input: {json.dumps(args_e, ensure_ascii=False)}")
            output.append(f"│")
            output.append(f"│  ◆ Original 完整输出:")
            output.append(f"│  {json.dumps(ro, indent=2, ensure_ascii=False)}")
            output.append(f"│")
            output.append(f"│  ◇ Enhanced 完整输出:")
            output.append(f"│  {json.dumps(re_, indent=2, ensure_ascii=False)}")
            output.append(f"└{'─'*71}")

    print("\n".join(output))

if __name__ == "__main__":
    main()
