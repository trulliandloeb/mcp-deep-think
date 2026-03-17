#!/usr/bin/env python3
"""
E2E A/B test v3: persistent MCP server process with non-blocking reads.
"""
import subprocess, json, os, sys, time, select, fcntl
import anthropic

def load_client():
    with open(os.path.expanduser("~/.nanobot/config.json")) as f:
        cfg = json.load(f)
    p = cfg["providers"]["anthropic"]
    return anthropic.Anthropic(api_key=p["apiKey"], base_url=p["apiBase"])

class MCPServer:
    def __init__(self, cwd, label):
        self.label = label
        self.proc = subprocess.Popen(
            ["node", "dist/index.js"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=cwd, bufsize=0
        )
        # Make stdout non-blocking
        fd = self.proc.stdout.fileno()
        fl = fcntl.fcntl(fd, fcntl.F_GETFL)
        fcntl.fcntl(fd, fcntl.F_SETFL, fl | os.O_NONBLOCK)
        
        self._id = 0
        # Initialize
        self._send({"jsonrpc":"2.0","id":self._next_id(),"method":"initialize","params":{
            "protocolVersion":"2025-03-26","capabilities":{},
            "clientInfo":{"name":"e2e","version":"0.1"}
        }})
        self._recv(timeout=10)
        self._send({"jsonrpc":"2.0","method":"notifications/initialized"})
        time.sleep(0.1)
        
        # Get tools
        self._send({"jsonrpc":"2.0","id":self._next_id(),"method":"tools/list","params":{}})
        resp = self._recv(timeout=10)
        self.tools_raw = resp.get("result",{}).get("tools",[])

    def _next_id(self):
        self._id += 1
        return self._id

    def _send(self, msg):
        data = json.dumps(msg) + "\n"
        self.proc.stdin.write(data.encode())
        self.proc.stdin.flush()

    def _recv(self, timeout=10):
        """Read one JSON-RPC response with timeout."""
        buf = b""
        deadline = time.time() + timeout
        while time.time() < deadline:
            ready, _, _ = select.select([self.proc.stdout], [], [], 0.1)
            if ready:
                chunk = self.proc.stdout.read(65536)
                if chunk:
                    buf += chunk
                    # Try to parse complete lines
                    lines = buf.split(b"\n")
                    for line in lines:
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line)
                            if "id" in msg:
                                return msg
                        except json.JSONDecodeError:
                            continue
            # Check if process died
            if self.proc.poll() is not None:
                break
        return {}

    def call_tool(self, name, args):
        rid = self._next_id()
        self._send({"jsonrpc":"2.0","id":rid,"method":"tools/call",
                     "params":{"name":name,"arguments":args}})
        resp = self._recv(timeout=15)
        content = resp.get("result",{}).get("content",[{}])
        if content:
            return content[0].get("text","")
        # Check for error
        if "error" in resp:
            return json.dumps(resp["error"])
        return ""

    def get_claude_tools(self):
        return [{
            "name": t["name"],
            "description": t.get("description",""),
            "input_schema": t.get("inputSchema",{})
        } for t in self.tools_raw]

    def stop(self):
        try:
            self.proc.terminate()
            self.proc.wait(timeout=5)
        except:
            self.proc.kill()

def run_conversation(client, mcp, question, system_prompt, max_turns=10):
    tools = mcp.get_claude_tools()
    messages = [{"role": "user", "content": question}]
    transcript = []
    transcript.append(f"**Question:** {question}\n")
    final_text = ""

    for turn in range(max_turns):
        print(f"    turn {turn+1}...", file=sys.stderr)
        response = client.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=4096,
            system=system_prompt,
            tools=tools,
            messages=messages
        )

        assistant_content = response.content
        messages.append({"role": "assistant", "content": assistant_content})
        
        tool_uses = [b for b in assistant_content if b.type == "tool_use"]
        text_blocks = [b for b in assistant_content if b.type == "text"]

        for tb in text_blocks:
            if tb.text.strip():
                transcript.append(f"**Claude (turn {turn+1}):**\n{tb.text}\n")

        if not tool_uses:
            final_text = "\n".join(tb.text for tb in text_blocks if tb.text.strip())
            break

        tool_results = []
        for tu in tool_uses:
            args_str = json.dumps(tu.input, indent=2, ensure_ascii=False)
            transcript.append(f"**→ {tu.name}**\n```json\n{args_str}\n```\n")

            result_text = mcp.call_tool(tu.name, tu.input)
            try:
                rd = json.dumps(json.loads(result_text), indent=2, ensure_ascii=False)
            except:
                rd = result_text
            transcript.append(f"**← Result:**\n```json\n{rd}\n```\n")

            tool_results.append({
                "type": "tool_result",
                "tool_use_id": tu.id,
                "content": result_text
            })

        messages.append({"role": "user", "content": tool_results})
    else:
        final_text = "(max turns reached)"

    return "\n".join(transcript), final_text, turn+1

QUESTIONS = [
    {
        "id": "q1",
        "title": "API 延迟优化",
        "prompt": "Our API has 3-second latency and users are complaining. The backend is Python Flask + PostgreSQL, no profiling data yet. Use the think/reflect/strategize tools to reason step by step. Set a strategy first, think through 4-5 steps, then reflect. Give a concrete action plan."
    },
    {
        "id": "q2",
        "title": "Redis vs Memcached 选型",
        "prompt": "We need a caching layer for our e-commerce platform: session storage, product catalog caching, real-time inventory, and a top-sellers leaderboard. Redis or Memcached? Use think/reflect/strategize tools to reason through this, then give a final recommendation."
    },
    {
        "id": "q3",
        "title": "微服务 vs 单体架构",
        "prompt": "3-person startup, B2B SaaS, early stage, need fast iteration, expect 100-1000 users year 1, mixed distributed systems experience. Microservices or monolith? Use think/reflect/strategize to analyze, then recommend."
    }
]

SYSTEM = """You are a senior software architect. Use the provided MCP tools:
1. strategize — set a reasoning strategy before thinking
2. think — record each reasoning step (use thoughtNumber/totalThoughts, include confidence)
3. reflect — after thinking, review your reasoning quality

Be systematic. Use at least 4 think calls."""

def main():
    client = load_client()
    orig_dir = "/home/jarno/.nanobot/workspace/tmp/mcp-orig"
    enh_dir = "/home/jarno/.nanobot/workspace/tmp/mcp-deep-think"

    out = ["# E2E Comparison: Original vs Enhanced mcp-deep-think\n"]
    out.append(f"*Model: claude-sonnet-4-20250514 | {time.strftime('%Y-%m-%d %H:%M')}*\n")
    out.append("*Persistent MCP server — thoughts persist across calls*\n")

    for q in QUESTIONS:
        print(f"\n{'='*50}\n  {q['title']}\n{'='*50}", file=sys.stderr)
        out.append(f"\n---\n\n# {q['title']}\n")

        # Original
        print(f"  [ORIGINAL] starting...", file=sys.stderr)
        mcp_o = MCPServer(orig_dir, "original")
        print(f"  [ORIGINAL] tools: {[t['name'] for t in mcp_o.tools_raw]}", file=sys.stderr)
        t_o, a_o, n_o = run_conversation(client, mcp_o, q["prompt"], SYSTEM)
        mcp_o.stop()
        print(f"  [ORIGINAL] done in {n_o} turns", file=sys.stderr)

        out.append(f"## ◆ Original ({n_o} turns)\n")
        out.append(t_o)
        out.append(f"\n### 📋 Final Answer (Original)\n{a_o}\n")

        # Enhanced
        print(f"  [ENHANCED] starting...", file=sys.stderr)
        mcp_e = MCPServer(enh_dir, "enhanced")
        print(f"  [ENHANCED] tools: {[t['name'] for t in mcp_e.tools_raw]}", file=sys.stderr)
        t_e, a_e, n_e = run_conversation(client, mcp_e, q["prompt"], SYSTEM)
        mcp_e.stop()
        print(f"  [ENHANCED] done in {n_e} turns", file=sys.stderr)

        out.append(f"\n## ◇ Enhanced ({n_e} turns)\n")
        out.append(t_e)
        out.append(f"\n### 📋 Final Answer (Enhanced)\n{a_e}\n")

    path = "/home/jarno/.nanobot/workspace/tmp/mcp-deep-think/e2e-v3.md"
    with open(path, "w") as f:
        f.write("\n".join(out))
    print(f"\n✅ Results: {path}", file=sys.stderr)

if __name__ == "__main__":
    main()
