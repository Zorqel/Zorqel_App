"""A small MCP server that runs Python in the Monty sandbox (https://github.com/pydantic/monty, MIT licence).

Code in the sandbox has no files, no network, no environment variables and no other programs.
Zorqel starts this with: uv run --no-project --python 3.13 --with pydantic-monty==1.7.0 python python_server.py
"""
import json
import sys

from pydantic_monty import CollectString, Monty, MontyCrashedError, MontyError

MAX_OUTPUT = 20_000
TOOL = {
    "name": "run_python",
    "description": (
        "Run a short Python program and return what it prints, plus the value of its last expression. "
        "Good for calculations, text and data. It runs in a sandbox: there are no files, no network and no packages such as numpy, "
        "only a part of the standard library. Each call starts fresh. Limits: 10 seconds and 256 MB."
    ),
    "inputSchema": {"type": "object", "properties": {"code": {"type": "string", "description": "The Python program"}}, "required": ["code"], "additionalProperties": False},
    "annotations": {"title": "Run Python", "readOnlyHint": True, "openWorldHint": False},
}


def run(pool: Monty, code: str) -> tuple[str, bool]:
    printed = CollectString()
    try:
        with pool.checkout(limits={"max_feed_duration_secs": 10, "max_memory": 256 * 1024 * 1024}) as session:
            value = session.feed_run(code, print_callback=printed)
        text, failed = printed.output + ("" if value is None else f"{value!r}\n"), False
    except MontyCrashedError:
        text, failed = printed.output + "The program was stopped, because it used too much time or memory.\n", True
    except MontyError as error:
        text, failed = printed.output + (error.display() if hasattr(error, "display") else str(error)), True
    return (text[:MAX_OUTPUT] + "\n(shortened)" if len(text) > MAX_OUTPUT else text) or "(no output)", failed


def answer(pool: Monty, method: str, params: dict) -> dict:
    if method == "initialize":
        return {"protocolVersion": params.get("protocolVersion", "2025-06-18"), "capabilities": {"tools": {}}, "serverInfo": {"name": "zorqel-python", "version": "1"}}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [TOOL]}
    if method == "tools/call" and params.get("name") == TOOL["name"]:
        code = (params.get("arguments") or {}).get("code")
        text, failed = run(pool, code) if isinstance(code, str) else ("The input needs the text field \"code\".", True)
        return {"content": [{"type": "text", "text": text}], "isError": failed}
    raise LookupError(method)


def main() -> None:
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    with Monty(request_timeout=20) as pool:
        for line in sys.stdin:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if not isinstance(message, dict) or "id" not in message or "method" not in message:
                continue  # Notifications need no answer.
            reply = {"jsonrpc": "2.0", "id": message["id"]}
            try:
                reply["result"] = answer(pool, message["method"], message.get("params") or {})
            except LookupError:
                reply["error"] = {"code": -32601, "message": "Unknown method or tool"}
            except Exception as error:  # One bad call must not end the server.
                reply["error"] = {"code": -32603, "message": f"{type(error).__name__}: {error}"}
            print(json.dumps(reply, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
