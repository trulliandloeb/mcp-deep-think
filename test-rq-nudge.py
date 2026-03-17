#!/usr/bin/env python3
"""Quick A/B test: does the nudge make Claude use reasoningQuality?
Compares BEFORE (e2e-v3.md already captured) vs AFTER (this run).
Single question only: "Redis vs Memcached 选型"
"""
import subprocess, json, sys, os, time

ANTHROPIC_KEY = None
ANTHROPIC_BASE = "https://aicore-llm-proxy.internal.cfapps.eu12.hana.ondemand.com/anthropic"

# Load key from nanobot config
with open(os.path.expanduser("~/.nanobot/config.json")) as f:
    cfg = json.load(f)
    ANTHROPIC_KEY = cfg["providers"]["anthropic"]["apiKey"]

ENHANCED_DIR = os.path.dirname(os.path.abspath(__file__))
QUESTION = "你正在设计一个高并发电商平台的缓存层，需要在 Redis 和 Memcached 之间做技术选型。请用 strategize 选择合适的策略，然后用 think 系统性地分析并给出推荐。"

import http.client, urllib.parse

def api_call(messages, tools):
    """Call Anthropic API."""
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
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE
        )
        self.req_id = 0
        self._init()
    
    def _read(self):
        header = b""
        while True:
            ch = self.proc.stdout.read(1)
            if not ch: return None
            header += ch
            if header.endswith(b"\r\n\r\n"): break
        length = int(header.decode().split(":")[1].strip())
        return json.loads(self.proc.stdout.read(length))

    def _send(self, method, params=None):
        self.req_id += 1
        msg = {"jsonrpc":"2.0","id":self.req_id,"method":method}
        if params: msg["params"] = params
        d = json.dumps(msg).encode()
        self.proc.stdin.write(f"Content-Length: {len(d)}\r\n\r\n".encode() + d)
        self.proc.stdin.flush()
        return self._read()

    def _notify(self, method, params=None):
        msg = {"jsonrpc":"2.0","method":method}
        if params: msg["params"] = params
        d = json.dumps(msg).encode()
        self.proc.stdin.write(f"Content-Length: {len(d)}\r\n\r\n".encode() + d)
        self.proc.stdin.flush()

    def _init(self):
        self._send("initialize", {
            "protocolVersion":"2025-03-26","capabilities":{},
            "clientInfo":{"name":"test","version":"1"}
        })
        self._notify("notifications/initialized")

    def list_tools(self):
        r = self._send("tools/list")
        return r["result"]["tools"]

    def call_tool(self, name, args):
        r = self._send("tools/call", {"name": name, "arguments": args})
        return r["result"]

    def close(self):
        self.proc.terminate()

def mcp_tools_to_anthropic(mcp_tools):
    """Convert MCP tool schemas to Anthropic format."""
    tools = []
    for t in mcp_tools:
        schema = t.get("inputSchema", {})
        # Ensure it has type: object
        if "type" not in schema:
            schema["type"] = "object"
        tools.append({
            "name": t["name"],
            "description": t.get("description", ""),
            "input_schema": schema,
        })
    return tools

def run_conversation(label, server_dir):
    print(f"\n  [{label}] starting...")
    mcp = MCPClient(server_dir)
    tools = mcp.list_tools()
    anthropic_tools = mcp_tools_to_anthropic(tools)
    print(f"  [{label}] tools: {[t['name'] for t in tools]}")

    messages = [{"role": "user", "content": QUESTION}]
    turns = 0
    rq_count = 0
    rq_values = []

    while turns < 15:
        turns += 1
        resp = api_call(messages, anthropic_tools)

        if resp.get("error"):
            print(f"  [{label}] API error: {resp['error']}")
            break

        stop = resp.get("stop_reason")
        content = resp.get("content", [])
        messages.append({"role": "assistant", "content": content})

        tool_calls = [b for b in content if b["type"] == "tool_use"]
        if not tool_calls:
            print(f"  [{label}] done in {turns} turns")
            break

        tool_results = []
        for tc in tool_calls:
            # Track reasoningQuality usage
            if tc["name"] == "think":
                rq = tc["input"].get("reasoningQuality")
                if rq:
                    rq_count += 1
                    rq_values.append(rq)
                print(f"    turn {turns}: think #{tc['input'].get('thoughtNumber','?')} rq={rq}")
            else:
                print(f"    turn {turns}: {tc['name']}")

            result = mcp.call_tool(tc["name"], tc["input"])
            tool_results.append({
                "type": "tool_result",
                "tool_use_id": tc["id"],
                "content": result["content"][0]["text"] if result.get("content") else "OK",
            })
        
        messages.append({"role": "user", "content": tool_results})

    mcp.close()
    return {
        "turns": turns,
        "rq_count": rq_count,
        "rq_values": rq_values,
        "messages": messages,
    }

# Run
print("=" * 60)
print("  reasoningQuality nudge A/B test")
print("  Question: Redis vs Memcached 选型")
print("=" * 60)

result = run_conversation("NUDGE", ENHANCED_DIR)

print(f"\n{'='*60}")
print(f"  RESULT")
print(f"{'='*60}")
print(f"  Turns: {result['turns']}")
print(f"  reasoningQuality used: {result['rq_count']} times")
print(f"  Values: {result['rq_values']}")
print(f"\n  BEFORE (from e2e-v3): 0 times in 10 turns")
print(f"  AFTER  (this run):    {result['rq_count']} times in {result['turns']} turns")

if result['rq_count'] > 0:
    print(f"\n  ✅ NUDGE WORKS — Claude now uses reasoningQuality!")
else:
    print(f"\n  ❌ NUDGE NOT ENOUGH — need stronger intervention")

# Save raw data
with open(os.path.join(ENHANCED_DIR, "rq-nudge-result.json"), "w") as f:
    json.dump(result, f, indent=2, ensure_ascii=False)
print(f"\n  Raw data: rq-nudge-result.json")
