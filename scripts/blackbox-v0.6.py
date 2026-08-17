#!/usr/bin/env python3
"""Isolated filesystem/lifecycle regression suite for the v0.6 standalone binary."""
import hashlib
import json
import os
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

EXE = Path(sys.argv[1]).resolve()
ROOT = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else Path(tempfile.mkdtemp(prefix="mcp-dt-v06-"))
CASES = ROOT / "cases"
TRACES = ROOT / "traces"
LOGS = ROOT / "logs"
for path in (CASES, TRACES, LOGS):
    path.mkdir(parents=True, exist_ok=True)
CHECKS = []


def check(name, condition, detail=""):
    CHECKS.append({"name": name, "ok": bool(condition), "detail": str(detail)})
    if not condition:
        raise AssertionError(f"{name}: {detail}")


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def setup(name, config=None, config_at="work"):
    case = CASES / name
    for child in ("home", "work", "xdg-config", "xdg-data", "xdg-state", "xdg-cache"):
        (case / child).mkdir(parents=True, exist_ok=True)
    config_path = case / config_at / ".deep-think.json"
    if config is not None:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(json.dumps(config, indent=2) + "\n")
    return case, config_path


def environment(case, extra=None):
    value = {
        "PATH": "/usr/bin:/bin",
        "HOME": str(case / "home"),
        "XDG_CONFIG_HOME": str(case / "xdg-config"),
        "XDG_DATA_HOME": str(case / "xdg-data"),
        "XDG_STATE_HOME": str(case / "xdg-state"),
        "XDG_CACHE_HOME": str(case / "xdg-cache"),
        "LC_ALL": "C.UTF-8",
    }
    if extra:
        value.update(extra)
    return value


class Client:
    def __init__(self, case, label="server", extra_env=None):
        self.case = case
        self.label = label
        self.next_id = 1
        trace = TRACES / f"{case.name}__{label}"
        command = [
            "strace", "-ff", "-yy", "-s", "500", "-o", str(trace),
            "-e", "trace=open,openat,creat,mkdir,mkdirat,unlink,unlinkat,rename,renameat,renameat2,rmdir,truncate,ftruncate,write,writev",
            str(EXE),
        ]
        self.process = subprocess.Popen(
            command,
            cwd=case / "work",
            env=environment(case, extra_env),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self.events = []

    def request(self, method, params):
        request_id = self.next_id
        self.next_id += 1
        message = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
        self.events.append({"send": message})
        self.process.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
        self.process.stdin.flush()
        deadline = time.monotonic() + 10
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"{self.case.name}:{method}")
            ready, _, _ = select.select([self.process.stdout], [], [], remaining)
            if not ready:
                raise TimeoutError(f"{self.case.name}:{method}")
            line = self.process.stdout.readline()
            if not line:
                raise RuntimeError(f"{self.case.name}:{method}: EOF")
            response = json.loads(line)
            self.events.append({"recv": response})
            if response.get("id") == request_id:
                return response

    def initialize(self):
        response = self.request("initialize", {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {"name": "v06-blackbox", "version": "1"},
        })
        self.process.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}) + "\n")
        self.process.stdin.flush()
        return response

    def tool(self, name, arguments):
        return self.request("tools/call", {"name": name, "arguments": arguments})

    def close(self):
        if self.process.stdin and not self.process.stdin.closed:
            self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.terminate()
            self.process.wait(timeout=3)
        stderr = self.process.stderr.read()
        (LOGS / f"{self.case.name}__{self.label}.json").write_text(json.dumps(self.events, indent=2) + "\n")
        (LOGS / f"{self.case.name}__{self.label}.stderr").write_text(stderr)


def payload(response):
    result = response.get("result", {})
    text = next((item.get("text", "") for item in result.get("content", []) if item.get("type") == "text"), "")
    try:
        data = json.loads(text)
    except Exception:
        data = text
    return result, data


def thought(number, total=4, **extra):
    value = {
        "thought": f"blackbox thought {number}",
        "thoughtNumber": number,
        "totalThoughts": total,
        "nextThoughtNeeded": number < total,
        "reasoningQuality": "high",
    }
    value.update(extra)
    return value


def scenario_default():
    case, _ = setup("01-default")
    client = Client(case)
    initialized = client.initialize()
    check("server_version", initialized["result"]["serverInfo"] == {"name": "mcp-deep-think", "version": "0.6.0"})
    _, data = payload(client.tool("think", thought(1, 1)))
    check("default_no_autocheckpoint", data["autoCheckpoint"] == {"saved": False}, data)
    client.close()
    check("default_creates_no_state_directory", not (case / "work" / ".deep-think").exists())


def scenario_auto_checkpoint():
    config = {
        "thinking": {"autoCheckpointEvery": 2},
        "persistence": {"directory": "state/sessions", "maxCheckpoints": 10, "autoSave": True},
        "memory": {"enabled": False},
    }
    case, _ = setup("02-auto-checkpoint", config)
    client = Client(case)
    client.initialize()
    states = []
    for index in range(1, 5):
        _, data = payload(client.tool("think", thought(index)))
        states.append(data["autoCheckpoint"]["saved"])
    client.close()
    check("auto_checkpoint_interval", states == [False, True, False, True], states)
    sessions = case / "work" / "state" / "sessions"
    files = sorted(sessions.glob("checkpoint-auto-*.json"))
    check("auto_checkpoint_files", len(files) == 2, files)
    if os.name != "nt":
        check("checkpoint_directory_mode", sessions.stat().st_mode & 0o777 == 0o700, oct(sessions.stat().st_mode & 0o777))
        check("checkpoint_file_mode", all(path.stat().st_mode & 0o777 == 0o600 for path in files))
    reopened = Client(case, "reopen")
    reopened.initialize()
    _, listed = payload(reopened.tool("checkpoint", {"operation": "list"}))
    reopened.close()
    check("auto_checkpoint_cross_process_list", len(listed["checkpoints"]) == 2, listed)


def scenario_memory():
    config = {
        "persistence": {"autoSave": False},
        "memory": {
            "enabled": True,
            "directory": "state/memory",
            "maxNodes": 2,
            "autoStore": False,
            "autoRecall": False,
        },
    }
    case, _ = setup("03-memory", config)
    client = Client(case)
    client.initialize()
    first_result, first = payload(client.tool("memory", {
        "operation": "store", "content": "自动检查点修复持久化", "type": "conclusion", "tags": ["持久化"],
    }))
    check("memory_first_store", not first_result.get("isError") and first["totalNodes"] == 1, first)
    _, queried = payload(client.tool("memory", {"operation": "query", "query": "检查点持久化"}))
    check("memory_chinese_query", len(queried["results"]) == 1, queried)
    client.tool("memory", {"operation": "store", "content": "second", "type": "evidence"})
    third_result, _ = payload(client.tool("memory", {"operation": "store", "content": "third"}))
    check("memory_max_nodes", third_result.get("isError") is True)
    traversal_result, _ = payload(client.tool("memory", {"operation": "switch-library", "library": "../../escaped"}))
    check("memory_traversal_rejected", traversal_result.get("isError") is True)
    client.close()
    memory_file = case / "work" / "state" / "memory" / "default.json"
    check("memory_directory_honored", memory_file.exists())
    if os.name != "nt":
        check("memory_file_mode", memory_file.stat().st_mode & 0o777 == 0o600, oct(memory_file.stat().st_mode & 0o777))
    check("memory_no_escape", not (case / "work" / "escaped.json").exists())


def scenario_rotation():
    config = {
        "persistence": {"directory": "state/sessions", "maxCheckpoints": 1, "autoSave": False},
        "memory": {"enabled": False},
    }
    case, _ = setup("04-rotation", config)
    sessions = case / "work" / "state" / "sessions"
    sessions.mkdir(parents=True)
    unrelated = sessions / "unrelated.json"
    unrelated.write_text('{"keep":true}\n')
    client = Client(case)
    client.initialize()
    client.tool("think", thought(1, 1))
    client.tool("checkpoint", {"operation": "save", "name": "first"})
    time.sleep(0.02)
    client.tool("checkpoint", {"operation": "save", "name": "second"})
    client.close()
    check("rotation_preserves_unrelated", json.loads(unrelated.read_text()) == {"keep": True})
    check("rotation_keeps_one_owned_file", len(list(sessions.glob("checkpoint-*.json"))) == 1)


def scenario_symlink():
    config = {
        "persistence": {"directory": "state/sessions", "maxCheckpoints": 10, "autoSave": False},
        "memory": {"enabled": False},
    }
    case, _ = setup("05-symlink", config)
    sessions = case / "work" / "state" / "sessions"
    sessions.mkdir(parents=True)
    victim = case / "work" / "victim.json"
    victim.write_text('{"protected":true}\n')
    (sessions / "checkpoint-linked.json").symlink_to(victim)
    client = Client(case)
    client.initialize()
    client.tool("think", thought(1, 1))
    linked_result, _ = payload(client.tool("checkpoint", {"operation": "save", "name": "linked"}))
    client.close()
    check("checkpoint_symlink_rejected", linked_result.get("isError") is True)
    check("checkpoint_symlink_target_unchanged", json.loads(victim.read_text()) == {"protected": True})


def scenario_external_config_anchor():
    config = {
        "thinking": {"autoCheckpointEvery": 1},
        "persistence": {"directory": "state/sessions", "autoSave": True},
        "memory": {"enabled": False},
    }
    case, config_path = setup("05-external-config", config, config_at=".")
    client = Client(case, extra_env={"MCP_DEEP_THINK_CONFIG": str(config_path)})
    client.initialize()
    client.tool("think", thought(1, 1))
    client.close()
    check("external_config_anchor", len(list((case / "state" / "sessions").glob("checkpoint-*.json"))) == 1)
    check("external_config_not_cwd", not (case / "work" / "state").exists())


def scenario_invalid_and_corrupt_config():
    case, config_path = setup("06-invalid-config")
    config_path.write_text('{"memory":{"enabled":"false"}}\n')
    client = Client(case)
    failed = False
    try:
        client.initialize()
    except RuntimeError:
        failed = True
    finally:
        client.close()
    check("invalid_config_fails_closed", failed)

    case, _ = setup("07-corrupt-memory", {
        "memory": {"enabled": True, "directory": "state/memory"},
        "persistence": {"autoSave": False},
    })
    memory_dir = case / "work" / "state" / "memory"
    memory_dir.mkdir(parents=True)
    library = memory_dir / "default.json"
    library.write_text("{broken")
    client = Client(case)
    failed = False
    try:
        client.initialize()
    except RuntimeError:
        failed = True
    finally:
        client.close()
    check("corrupt_memory_fails_closed", failed)
    check("corrupt_memory_unchanged", library.read_text() == "{broken")


def scenario_ephemeral_session():
    config = {
        "persistence": {"stateDirectory": "state/sessions", "directory": "state/checkpoints", "autoSave": False},
        "memory": {"enabled": False},
    }
    case, _ = setup("08-ephemeral-session", config)
    creator = Client(case, "create"); creator.initialize()
    _, created = payload(creator.tool("session", {"operation": "create", "name": "ephemeral"}))
    creator.close()
    session_id = created["sessionId"]
    check("session_create_revision_zero", created["revision"] == 0, created)

    first = Client(case, "think-1"); first.initialize()
    _, first_result = payload(first.tool("think", {
        "sessionId": session_id, "expectedRevision": 0,
        "thought": "first", "thoughtNumber": 1, "totalThoughts": 2, "nextThoughtNeeded": True,
    }))
    first.close()
    second = Client(case, "think-2"); second.initialize()
    _, second_result = payload(second.tool("think", {
        "sessionId": session_id, "expectedRevision": 1,
        "thought": "second", "thoughtNumber": 2, "totalThoughts": 2, "nextThoughtNeeded": False,
    }))
    second.close()
    reader = Client(case, "read"); reader.initialize()
    _, reflected = payload(reader.tool("reflect", {"sessionId": session_id, "focus": "progress", "format": "json"}))
    _, summary = payload(reader.tool("session", {"operation": "get", "sessionId": session_id}))
    reader.close()
    check("ephemeral_session_revisions", first_result["revision"] == 1 and second_result["revision"] == 2)
    check("ephemeral_session_history", reflected["progress"]["totalThoughts"] == 2 and summary["thoughtCount"] == 2)
    state_file = case / "work" / "state" / "sessions" / f"session-{session_id}.json"
    check("session_state_file", state_file.exists())
    if os.name != "nt": check("session_state_private", state_file.stat().st_mode & 0o777 == 0o600)


def scenario_session_isolation_and_checkpoints():
    config = {
        "persistence": {"stateDirectory": "state/sessions", "directory": "state/checkpoints", "autoSave": False},
        "memory": {"enabled": False},
    }
    case, _ = setup("09-session-isolation", config)
    c = Client(case); c.initialize()
    _, a = payload(c.tool("session", {"operation": "create", "name": "a"}))
    _, b = payload(c.tool("session", {"operation": "create", "name": "b"}))
    for item, text in ((a, "A root"), (b, "B root")):
        c.tool("think", {"sessionId": item["sessionId"], "expectedRevision": 0, "thought": text,
                         "thoughtNumber": 1, "totalThoughts": 2, "nextThoughtNeeded": True})
    c.tool("strategize", {"operation": "set", "sessionId": a["sessionId"], "expectedRevision": 1,
                           "strategy": "red-team"})
    c.tool("think", {"sessionId": a["sessionId"], "expectedRevision": 2, "thought": "A branch",
                     "thoughtNumber": 2, "totalThoughts": 2, "nextThoughtNeeded": False,
                     "branchFromThought": 1, "branchId": "a-only"})
    _, sa = payload(c.tool("session", {"operation": "get", "sessionId": a["sessionId"]}))
    _, sb = payload(c.tool("session", {"operation": "get", "sessionId": b["sessionId"]}))
    check("interleaved_session_isolation", sa["revision"] == 3 and sa["branchCount"] == 1 and
          sb["revision"] == 1 and sb["branchCount"] == 0, {"a": sa, "b": sb})

    for item in (a, b):
        c.tool("checkpoint", {"operation": "save", "sessionId": item["sessionId"], "name": "same-name"})
    _, list_a = payload(c.tool("checkpoint", {"operation": "list", "sessionId": a["sessionId"]}))
    _, list_b = payload(c.tool("checkpoint", {"operation": "list", "sessionId": b["sessionId"]}))
    check("session_checkpoint_namespaces", list_a["checkpoints"][0]["thoughtCount"] == 2 and
          list_b["checkpoints"][0]["thoughtCount"] == 1)

    c.tool("think", {"sessionId": a["sessionId"], "expectedRevision": 3, "thought": "later",
                     "thoughtNumber": 3, "totalThoughts": 3, "nextThoughtNeeded": False})
    _, restored = payload(c.tool("checkpoint", {"operation": "load", "sessionId": a["sessionId"],
                                                 "expectedRevision": 4, "name": "same-name"}))
    _, forked = payload(c.tool("checkpoint", {"operation": "fork", "sessionId": a["sessionId"],
                                               "name": "same-name", "newSessionName": "forked"}))
    check("checkpoint_restore_retains_session", restored["sessionId"] == a["sessionId"] and
          restored["revision"] == 5 and restored["thoughtCount"] == 2, restored)
    check("checkpoint_fork_new_session", forked["sessionId"] != a["sessionId"] and
          forked["revision"] == 0 and forked["thoughtCount"] == 2, forked)
    c.close()


def scenario_concurrent_revision():
    config = {
        "persistence": {"stateDirectory": "state/sessions", "directory": "state/checkpoints", "autoSave": False},
        "memory": {"enabled": False},
    }
    case, _ = setup("10-concurrent-revision", config)
    creator = Client(case, "create"); creator.initialize()
    _, created = payload(creator.tool("session", {"operation": "create"})); creator.close()
    session_id = created["sessionId"]

    def writer(index):
        client = Client(case, f"writer-{index}"); client.initialize()
        response = client.tool("think", {"sessionId": session_id, "expectedRevision": 0,
            "thought": f"writer {index}", "thoughtNumber": index, "totalThoughts": 2, "nextThoughtNeeded": False})
        client.close()
        return response["result"].get("isError", False), payload(response)[1]

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(writer, (1, 2)))
    check("concurrent_revision_one_winner", sum(not is_error for is_error, _ in results) == 1, results)
    check("concurrent_revision_one_conflict", sum(is_error and "Revision conflict" in str(data) for is_error, data in results) == 1, results)
    reader = Client(case, "read"); reader.initialize()
    _, summary = payload(reader.tool("session", {"operation": "get", "sessionId": session_id})); reader.close()
    check("concurrent_revision_no_silent_loss", summary["revision"] == 1 and summary["thoughtCount"] == 1, summary)


def scenario_concurrent_memory():
    config = {
        "persistence": {"stateDirectory": "state/sessions", "directory": "state/checkpoints", "autoSave": False},
        "memory": {"enabled": True, "directory": "state/memory", "maxNodes": 100,
                   "autoStore": False, "autoRecall": False},
    }
    case, _ = setup("11-concurrent-memory", config)

    def writer(index):
        client = Client(case, f"memory-{index}"); client.initialize()
        response = client.tool("memory", {"operation": "store", "library": "shared",
                                          "content": f"writer {index}", "type": "thought"})
        client.close(); return response

    with ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(writer, (1, 2)))
    reader = Client(case, "read"); reader.initialize()
    _, queried = payload(reader.tool("memory", {"operation": "query", "library": "shared",
                                                 "query": "writer", "limit": 10})); reader.close()
    check("concurrent_memory_no_lost_update", queried["totalSearched"] == 2 and
          queried["revision"] == 2 and len(queried["results"]) == 2, queried)


def scenario_corrupt_session():
    config = {
        "persistence": {"stateDirectory": "state/sessions", "directory": "state/checkpoints", "autoSave": False},
        "memory": {"enabled": False},
    }
    case, _ = setup("12-corrupt-session", config)
    creator = Client(case, "create"); creator.initialize()
    _, created = payload(creator.tool("session", {"operation": "create"})); creator.close()
    state = case / "work" / "state" / "sessions" / f"session-{created['sessionId']}.json"
    state.write_text("{broken")
    reader = Client(case, "read"); reader.initialize()
    response = reader.tool("session", {"operation": "get", "sessionId": created["sessionId"]}); reader.close()
    check("corrupt_session_fails_closed", response["result"].get("isError") is True)
    check("corrupt_session_unchanged", state.read_text() == "{broken")


def check_trace_containment():
    mutation = re.compile(r"^(?:open|openat|creat|mkdir|mkdirat|unlink|unlinkat|rename|renameat|renameat2|rmdir|truncate)\(")
    write_flag = re.compile(r"O_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)")
    path_pattern = re.compile(r'"([^"]+)"')
    outside = []
    for trace in TRACES.glob("*"):
        for number, line in enumerate(trace.read_text(errors="replace").splitlines(), 1):
            if not mutation.match(line) or " = -1 " in line:
                continue
            operation = line.split("(", 1)[0]
            if operation in ("open", "openat") and not write_flag.search(line):
                continue
            paths = path_pattern.findall(line)
            relevant = paths if operation.startswith("rename") else paths[:1]
            for path in relevant:
                if not path.startswith(str(ROOT)):
                    outside.append((trace.name, number, operation, path))
    check("strace_no_successful_mutation_outside_root", not outside, outside[:10])


for scenario in (
    scenario_default,
    scenario_auto_checkpoint,
    scenario_memory,
    scenario_rotation,
    scenario_symlink,
    scenario_external_config_anchor,
    scenario_invalid_and_corrupt_config,
    scenario_ephemeral_session,
    scenario_session_isolation_and_checkpoints,
    scenario_concurrent_revision,
    scenario_concurrent_memory,
    scenario_corrupt_session,
):
    scenario()
    print(f"OK {scenario.__name__}")
check_trace_containment()
summary = {
    "binary": str(EXE),
    "binarySha256": sha256(EXE),
    "passed": sum(item["ok"] for item in CHECKS),
    "total": len(CHECKS),
    "allOk": all(item["ok"] for item in CHECKS),
    "checks": CHECKS,
}
(ROOT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
print(json.dumps(summary, ensure_ascii=False, indent=2))
sys.exit(0 if summary["allOk"] else 1)
