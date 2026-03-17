#!/usr/bin/env python3
"""A/B test: does improved prompt + nudge make Claude use reasoningQuality?
Uses newline-delimited JSON stdio (SDK 1.26.0 format).
"""
import subprocess, json, sys, os, time, threading
import http.client, urllib.parse

ANTHROPIC_BASE = "https://aicore-llm-proxy.internal.cfapps.eu12.hana.ondemand.com/anthropic"
with open(os.path.expanduser("~/.nanobot/config.json")) as f:
    ANTHROPIC_KEY = json.load(f)["providers"]["anthropic"]["apiKey"]

QUESTION = "你正在设计一个高并发电商平台的缓存层，需要在 Redis 和 Memcached 之间做技术选型。请用 strategize 选择合适的策略，然后用 think 系统性地分析并给出推荐。"

def api_call(messages, tools):
    url = urllib.parse.urlparse(ANTHROPIC_BASE)
    conn = http.client.HTTPSConnection(url.hostname, url.port or 443)
    body = json.dumps({
        "model": "claude-sonnet-4-20250514",
        "max_tokens": 4096,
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
    return data

class MCPClient:
    def __init__(self, server_dir):
        self.proc = subprocess.Popen(
            ["node", f"{server_dir}/dist/index.js"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        threading.Thread(target=lambda: self.proc.stderr.read(), daemon=True).start()
        time.sleep(0.3)
        self._init()

    def _send(self, obj):
        self.proc.stdin.write((json.dumps(obj)+"\n").encode())
        self.proc.stdin.flush()

    def _read(self):
        line = self.proc.stdout.readline()
        return json.loads(line) if line else None

    def _init(self):
        self._send({"jsonrpc":"2.0","id":0,"method":"initialize","params":{
            "protocolVersion":"2025-03-26","capabilities":{},
            "clientInfo":{"name":"test","version":"1"}}})
        self._read()
        self._send({"jsonrpc":"2.0","method":"notifications/initialized"})
        time.sleep(0.2)

    def list_tools(self):
        self._send({"jsonrpc":"2.0","id":99,"method":"tools/list"})
        return self._read()["result"]["tools"]

    def call_tool(self, name, args):
        self._send({"jsonrpc":"2.0","id":100,"method":"tools/call","params":{"name":name,"arguments":args}})
        return self._read()["result"]

    def close(self):
        self.proc.terminate()

def mcp_to_anthropic_tools(mcp_tools):
    out = []
    for t in mcp_tools:
        schema = t.get("inputSchema", {"type":"object"})
        if "type" not in schema: schema["type"] = "object"
        out.append({"name":t["name"],"description":t.get("description",""),"input_schema":schema})
    return out

def run(label, server_dir):
    print(f"\n{'='*50}")
    print(f"  [{label}] Starting...")
    print(f"{'='*50}")

    mcp = MCPClient(server_dir)
    tools = mcp.list_tools()
    a_tools = mcp_to_anthropic_tools(tools)
    print(f"  Tools: {[t['name'] for t in tools]}")

    messages = [{"role":"user","content":QUESTION}]
    turns = 0
    think_calls = []

    while turns < 12:
        turns += 1
        resp = api_call(messages, a_tools)

        if resp.get("error"):
            print(f"  ❌ API error: {resp['error']}")
            break

        content = resp.get("content", [])
        messages.append({"role":"assistant","content":content})

        tool_calls = [b for b in content if b["type"] == "tool_use"]
        if not tool_calls:
            # Final text
            text_parts = [b["text"] for b in content if b.get("type") == "text"]
            print(f"  → Done in {turns} turns")
            break

        tool_results = []
        for tc in tool_calls:
            if tc["name"] == "think":
                rq = tc["input"].get("reasoningQuality")
                num = tc["input"].get("thoughtNumber", "?")
                think_calls.append({"num": num, "rq": rq})
                print(f"    T{turns}: think #{num}  rq={rq or '—'}")
            else:
                print(f"    T{turns}: {tc['name']}")

            result = mcp.call_tool(tc["name"], tc["input"])
            text = result["content"][0]["text"] if result.get("content") else "OK"
            tool_results.append({"type":"tool_result","tool_use_id":tc["id"],"content":text})

        messages.append({"role":"user","content":tool_results})

    mcp.close()

    rq_used = sum(1 for t in think_calls if t["rq"])
    rq_total = len(think_calls)
    print(f"\n  📊 {label}: {rq_used}/{rq_total} think calls used reasoningQuality")
    return {"turns": turns, "think_calls": think_calls, "rq_used": rq_used, "rq_total": rq_total}

# --- Main ---
print("🧪 reasoningQuality A/B Test")
print(f"   Question: Redis vs Memcached 选型")
print(f"   Model: claude-sonnet-4-20250514")

BASE = os.path.dirname(os.path.abspath(__file__))
ORIG = os.path.join(os.path.dirname(BASE), "mcp-deep-think-orig-clean")

results = {}

# Run original first
if os.path.exists(ORIG):
    results["ORIGINAL"] = run("ORIGINAL", ORIG)
else:
    print(f"\n  ⚠️ Original not found at {ORIG}, skipping")

# Run enhanced
results["ENHANCED"] = run("ENHANCED", BASE)

# Summary
print(f"\n{'='*50}")
print(f"  SUMMARY")
print(f"{'='*50}")
for label, r in results.items():
    pct = f"{r['rq_used']/r['rq_total']*100:.0f}%" if r['rq_total'] > 0 else "N/A"
    print(f"  {label}: {r['rq_used']}/{r['rq_total']} ({pct}) in {r['turns']} turns")

with open(os.path.join(BASE, "rq-ab-result.json"), "w") as f:
    json.dump(results, f, indent=2, ensure_ascii=False)
print(f"\n  Raw data → rq-ab-result.json")
