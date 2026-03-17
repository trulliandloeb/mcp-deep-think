#!/usr/bin/env python3
"""
E2E A/B test: Claude uses original vs enhanced mcp-deep-think.
Uses one-shot subprocess calls to avoid stdin/stdout hanging.
"""
import subprocess, json, os, sys, time
import anthropic

def load_client():
    with open(os.path.expanduser("~/.nanobot/config.json")) as f:
        cfg = json.load(f)
    p = cfg["providers"]["anthropic"]
    return anthropic.Anthropic(api_key=p["apiKey"], base_url=p["apiBase"])

# ============================================================
# MCP one-shot caller (no persistent connection)
# ============================================================
def mcp_call(cwd, method, params=None, req_id=1):
    """Send init + method in one shot, return result."""
    init_msg = {"jsonrpc":"2.0","id":0,"method":"initialize","params":{
        "protocolVersion":"2025-03-26","capabilities":{},
        "clientInfo":{"name":"test","version":"0.1"}
    }}
    notif = {"jsonrpc":"2.0","method":"notifications/initialized"}
    call_msg = {"jsonrpc":"2.0","id":req_id,"method":method}
    if params:
        call_msg["params"] = params

    stdin_data = "\n".join([json.dumps(m) for m in [init_msg, notif, call_msg]]) + "\n"

    proc = subprocess.run(
        ["node", "dist/index.js"],
        input=stdin_data, capture_output=True, text=True,
        cwd=cwd, timeout=15
    )

    # Parse all JSON lines from stdout, find our response
    for line in proc.stdout.strip().split("\n"):
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
            if msg.get("id") == req_id:
                return msg.get("result", {})
        except:
            continue
    return {}

def mcp_tool_call(cwd, tool_name, args):
    """Call a single MCP tool, return text content."""
    result = mcp_call(cwd, "tools/call", {"name": tool_name, "arguments": args}, req_id=99)
    content = result.get("content", [{}])
    if content:
        return content[0].get("text", "")
    return ""

def mcp_list_tools(cwd):
    """Get tool list from MCP server."""
    result = mcp_call(cwd, "tools/list", {}, req_id=2)
    return result.get("tools", [])

def tools_to_claude_format(tools_raw):
    """Convert MCP tool schemas to Claude API tool format."""
    return [{
        "name": t["name"],
        "description": t.get("description", ""),
        "input_schema": t.get("inputSchema", {})
    } for t in tools_raw]

# ============================================================
# Run one conversation
# ============================================================
def run_conversation(client, cwd, question, system_prompt, max_turns=10):
    tools_raw = mcp_list_tools(cwd)
    tools = tools_to_claude_format(tools_raw)
    messages = [{"role": "user", "content": question}]
    transcript = []
    transcript.append(f"**Question:** {question}\n")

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
            break

        tool_results = []
        for tu in tool_uses:
            args_str = json.dumps(tu.input, indent=2, ensure_ascii=False)
            transcript.append(f"**→ {tu.name}**\n```json\n{args_str}\n```\n")

            result_text = mcp_tool_call(cwd, tu.name, tu.input)
            try:
                result_obj = json.loads(result_text)
                result_display = json.dumps(result_obj, indent=2, ensure_ascii=False)
            except:
                result_display = result_text
            transcript.append(f"**← Result:**\n```json\n{result_display}\n```\n")

            tool_results.append({
                "type": "tool_result",
                "tool_use_id": tu.id,
                "content": result_text
            })

        messages.append({"role": "user", "content": tool_results})

    # Extract final text
    final_text = ""
    for b in response.content:
        if b.type == "text":
            final_text += b.text

    return "\n".join(transcript), final_text, turn+1

# ============================================================
# Main
# ============================================================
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

    for q in QUESTIONS:
        print(f"\n{'='*50}\n  {q['title']}\n{'='*50}", file=sys.stderr)

        out.append(f"\n---\n\n# {q['title']}\n")

        # Original
        print(f"  [ORIGINAL] starting...", file=sys.stderr)
        t_orig, ans_orig, turns_orig = run_conversation(client, orig_dir, q["prompt"], SYSTEM)
        print(f"  [ORIGINAL] done in {turns_orig} turns", file=sys.stderr)

        out.append(f"## ◆ Original ({turns_orig} turns)\n")
        out.append(t_orig)
        out.append(f"\n### 📋 Final Answer (Original)\n{ans_orig}\n")

        # Enhanced
        print(f"  [ENHANCED] starting...", file=sys.stderr)
        t_enh, ans_enh, turns_enh = run_conversation(client, enh_dir, q["prompt"], SYSTEM)
        print(f"  [ENHANCED] done in {turns_enh} turns", file=sys.stderr)

        out.append(f"\n## ◇ Enhanced ({turns_enh} turns)\n")
        out.append(t_enh)
        out.append(f"\n### 📋 Final Answer (Enhanced)\n{ans_enh}\n")

    output_path = "/home/jarno/.nanobot/workspace/tmp/mcp-deep-think/e2e-comparison.md"
    with open(output_path, "w") as f:
        f.write("\n".join(out))
    print(f"\n✅ Results: {output_path}", file=sys.stderr)

if __name__ == "__main__":
    main()
