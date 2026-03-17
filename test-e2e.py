#!/usr/bin/env python3
"""
End-to-end A/B test: real LLM (Claude) using original vs enhanced mcp-deep-think.

For each test question:
1. Start original MCP server → Claude uses it to think → save transcript
2. Start enhanced MCP server → Claude uses it to think → save transcript
3. Compare final answers
"""
import subprocess, json, os, sys, time
import anthropic

# ============================================================
# MCP Server wrapper
# ============================================================
class MCPServer:
    def __init__(self, cwd, label):
        self.label = label
        self.proc = subprocess.Popen(
            ["node", "dist/index.js"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=cwd
        )
        self._init()

    def _send(self, msg):
        self.proc.stdin.write((json.dumps(msg) + "\n").encode())
        self.proc.stdin.flush()

    def _recv(self):
        line = self.proc.stdout.readline().decode().strip()
        while not line:
            line = self.proc.stdout.readline().decode().strip()
        return json.loads(line)

    def _init(self):
        self._send({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":"2025-03-26","capabilities":{},
            "clientInfo":{"name":"e2e-test","version":"0.1"}
        }})
        resp = self._recv()
        self.tools_raw = None
        # Get tool list
        self._send({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
        resp = self._recv()
        self.tools_raw = resp.get("result",{}).get("tools",[])
        self._send({"jsonrpc":"2.0","method":"notifications/initialized"})

    def call_tool(self, name, args):
        self._send({"jsonrpc":"2.0","id":99,"method":"tools/call",
                     "params":{"name":name,"arguments":args}})
        resp = self._recv()
        text = resp.get("result",{}).get("content",[{}])[0].get("text","")
        return text

    def get_claude_tools(self):
        """Convert MCP tool schemas to Claude API tool format."""
        claude_tools = []
        for t in self.tools_raw:
            schema = t.get("inputSchema", {})
            claude_tools.append({
                "name": t["name"],
                "description": t.get("description",""),
                "input_schema": schema
            })
        return claude_tools

    def stop(self):
        self.proc.terminate()
        self.proc.wait(timeout=5)


# ============================================================
# Run one conversation
# ============================================================
def run_conversation(client, mcp: MCPServer, question: str, system_prompt: str, max_turns=12):
    """Run a full conversation loop: Claude thinks using MCP tools, returns final answer."""
    tools = mcp.get_claude_tools()
    messages = [{"role": "user", "content": question}]
    transcript = []
    transcript.append(f"## Question\n{question}\n")

    for turn in range(max_turns):
        response = client.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=4096,
            system=system_prompt,
            tools=tools,
            messages=messages
        )

        # Process response
        assistant_content = response.content
        messages.append({"role": "assistant", "content": assistant_content})

        # Check if there are tool calls
        tool_uses = [b for b in assistant_content if b.type == "tool_use"]
        text_blocks = [b for b in assistant_content if b.type == "text"]

        # Record text
        for tb in text_blocks:
            if tb.text.strip():
                transcript.append(f"### Claude (turn {turn+1})\n{tb.text}\n")

        if not tool_uses:
            # No tool calls — conversation done
            break

        # Process tool calls
        tool_results = []
        for tu in tool_uses:
            transcript.append(f"### Tool Call: `{tu.name}`\n```json\n{json.dumps(tu.input, indent=2, ensure_ascii=False)}\n```\n")
            result_text = mcp.call_tool(tu.name, tu.input)
            # Pretty-print JSON results
            try:
                result_obj = json.loads(result_text)
                result_display = json.dumps(result_obj, indent=2, ensure_ascii=False)
            except:
                result_display = result_text
            transcript.append(f"### Tool Result\n```json\n{result_display}\n```\n")
            tool_results.append({
                "type": "tool_result",
                "tool_use_id": tu.id,
                "content": result_text
            })

        messages.append({"role": "user", "content": tool_results})

    # Extract final answer
    final_text = ""
    for b in assistant_content:
        if b.type == "text":
            final_text += b.text

    return "\n".join(transcript), final_text


# ============================================================
# Test questions
# ============================================================
QUESTIONS = [
    {
        "id": "q1",
        "title": "API 延迟优化",
        "prompt": """Our API has 3-second latency and users are complaining. The backend is a Python Flask app with PostgreSQL. We have no profiling data yet. 

Use the think/reflect/strategize tools to reason through this problem step by step. First set a strategy, then think through at least 4-5 thoughts, and finally reflect on your reasoning. Give me a concrete action plan at the end."""
    },
    {
        "id": "q2",
        "title": "技术选型：Redis vs Memcached",
        "prompt": """We need to add a caching layer to our e-commerce platform. Should we use Redis or Memcached? 

Our requirements: session storage, product catalog caching, real-time inventory counts, and a simple leaderboard for top sellers.

Use the think/reflect/strategize tools to reason through this decision. Think through at least 4-5 steps, then reflect and give a final recommendation."""
    },
    {
        "id": "q3",
        "title": "微服务 vs 单体",
        "prompt": """We're a 3-person startup building a B2B SaaS product. We need to decide: microservices or monolith?

Context: early stage, need to iterate fast, expect 100-1000 users in year 1, team has mixed experience with distributed systems.

Use the think/reflect/strategize tools to analyze this architecture decision. Think through multiple angles, then reflect and give your recommendation."""
    }
]

SYSTEM_PROMPT = """You are a senior software architect. When reasoning through problems, use the provided tools:

1. **strategize** — set a reasoning strategy (e.g., first-principles, pros-and-cons) before you start thinking
2. **think** — record each step of your reasoning. Use thoughtNumber/totalThoughts to track progress. Include confidence scores.
3. **reflect** — after thinking, reflect on your reasoning quality and check for gaps

Think deeply and systematically. Use at least 4-5 think calls per problem."""

def main():
    import json as _json
    with open(os.path.expanduser("~/.nanobot/config.json")) as _f:
        _cfg = _json.load(_f)
    _p = _cfg["providers"]["anthropic"]
    client = anthropic.Anthropic(api_key=_p["apiKey"], base_url=_p["apiBase"])

    orig_dir = "/home/jarno/.nanobot/workspace/tmp/mcp-orig"
    enhanced_dir = "/home/jarno/.nanobot/workspace/tmp/mcp-deep-think"

    all_output = ["# End-to-End Comparison: Original vs Enhanced mcp-deep-think\n"]
    all_output.append(f"Model: claude-sonnet-4-20250514 | Date: 2026-03-16\n")

    for q in QUESTIONS:
        print(f"\n{'='*60}", file=sys.stderr)
        print(f"  Testing: {q['title']}", file=sys.stderr)
        print(f"{'='*60}", file=sys.stderr)

        all_output.append(f"\n{'='*72}")
        all_output.append(f"# {q['title']}")
        all_output.append(f"{'='*72}\n")

        # --- Original ---
        print(f"  Running ORIGINAL...", file=sys.stderr)
        mcp_orig = MCPServer(orig_dir, "original")
        transcript_orig, answer_orig = run_conversation(
            client, mcp_orig, q["prompt"], SYSTEM_PROMPT
        )
        mcp_orig.stop()

        all_output.append(f"# ◆ ORIGINAL VERSION\n")
        all_output.append(transcript_orig)
        all_output.append(f"\n---\n### Final Answer (Original)\n{answer_orig}\n")

        # --- Enhanced ---
        print(f"  Running ENHANCED...", file=sys.stderr)
        mcp_enh = MCPServer(enhanced_dir, "enhanced")
        transcript_enh, answer_enh = run_conversation(
            client, mcp_enh, q["prompt"], SYSTEM_PROMPT
        )
        mcp_enh.stop()

        all_output.append(f"\n# ◇ ENHANCED VERSION (Sprint 1)\n")
        all_output.append(transcript_enh)
        all_output.append(f"\n---\n### Final Answer (Enhanced)\n{answer_enh}\n")

        print(f"  Done: {q['title']}", file=sys.stderr)

    # Write output
    output_path = "/home/jarno/.nanobot/workspace/tmp/mcp-deep-think/e2e-comparison.md"
    with open(output_path, "w") as f:
        f.write("\n".join(all_output))
    print(f"\nResults written to {output_path}", file=sys.stderr)

if __name__ == "__main__":
    main()
