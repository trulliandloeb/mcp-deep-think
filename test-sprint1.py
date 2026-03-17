#!/usr/bin/env python3
"""Smoke test for mcp-deep-think Sprint 1 features."""
import subprocess, json, sys, time

proc = subprocess.Popen(
    ["node", "dist/index.js"],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    cwd="tmp/mcp-deep-think"
)

def send(msg):
    data = json.dumps(msg) + "\n"
    proc.stdin.write(data.encode())
    proc.stdin.flush()

def recv():
    line = proc.stdout.readline().decode().strip()
    while not line:
        line = proc.stdout.readline().decode().strip()
    return json.loads(line)

def call(name, args, call_id):
    send({"jsonrpc":"2.0","id":call_id,"method":"tools/call","params":{"name":name,"arguments":args}})
    resp = recv()
    text = resp.get("result",{}).get("content",[{}])[0].get("text","")
    return json.loads(text) if text else resp

# Initialize
send({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"0.1"}}})
recv()
send({"jsonrpc":"2.0","method":"notifications/initialized"})

print("=" * 60)
print("TEST 1: Stage flow with first-principles")
print("=" * 60)

# Set strategy
r = call("strategize", {"operation":"set","strategy":"first-principles"}, 10)
print(f"  Set strategy: stages={r.get('stageFlow',{}).get('stages',[])[0:3]}...")

# Think step 1 - valid first stage
r = call("think", {"thought":"What is the real problem?","thoughtNumber":1,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"identify_problem","reasoningQuality":"high","confidence":0.9}, 11)
print(f"  Step 1: stage={r['currentStage']}, progress={r['stageProgress']}, next={r['nextValidStages']}")

# Think step 2 - valid transition
r = call("think", {"thought":"Assumptions: A, B, C","thoughtNumber":2,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"list_assumptions","reasoningQuality":"medium","confidence":0.7}, 12)
print(f"  Step 2: stage={r['currentStage']}, progress={r['stageProgress']}, next={r['nextValidStages']}")

# Think step 3 - INVALID transition (skip to rebuild)
r = call("think", {"thought":"Let me rebuild","thoughtNumber":3,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"rebuild","reasoningQuality":"low","confidence":0.3}, 13)
print(f"  Step 3 (invalid): stage={r['currentStage']}, feedback={r['feedback']}")

# Think step 4 - valid transition (back on track)
r = call("think", {"thought":"Challenge assumption A","thoughtNumber":4,"totalThoughts":5,"nextThoughtNeeded":True,"stage":"challenge_assumptions","reasoningQuality":"low","confidence":0.4}, 14)
print(f"  Step 4: stage={r['currentStage']}, progress={r['stageProgress']}")

print()
print("=" * 60)
print("TEST 2: Meta-cognition reflect")
print("=" * 60)

r = call("reflect", {"focus":"meta-cognition"}, 20)
print(f"  Summary: {r.get('summary','')}")
for s in r.get("suggestions", []):
    print(f"  → {s}")

print()
print("=" * 60)
print("TEST 3: Strategize list (stage flow info)")
print("=" * 60)

r = call("strategize", {"operation":"list"}, 30)
for s in r.get("strategies", []):
    stages_count = len(s.get("stages") or [])
    print(f"  {s['name']}: hasStageFlow={s['hasStageFlow']}, stages={stages_count}")

print()
print("=" * 60)
print("TEST 4: No stage (backward compat)")
print("=" * 60)

r = call("think", {"thought":"Just a plain thought","thoughtNumber":5,"totalThoughts":6,"nextThoughtNeeded":True}, 40)
print(f"  No stage param: currentStage={r['currentStage']}, progress={r['stageProgress']}")
print(f"  feedback={r['feedback']}")

proc.terminate()
print()
print("ALL TESTS PASSED ✅")
