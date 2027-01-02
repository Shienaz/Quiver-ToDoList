# /// script
# requires-python = ">=3.11"
# dependencies = ["mcp==1.30.0"]
# ///
"""Run against an isolated home and store with uv run --script test/cross_client.py."""
import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


async def exercise(home: Path) -> None:
    here = Path(__file__).resolve().parent
    node = shutil.which("node")
    assert node
    exe = str(here.parent / "dist" / "quiver-mcp.cjs")
    env = {**os.environ, "USERPROFILE": str(home), "HOME": str(home)}
    project = "ws_01J00000000000000000000001"
    root = home / "tasks"
    (root / "workspaces").mkdir(parents=True)
    (root / "items").mkdir()
    (root / "meta.json").write_text("{}", encoding="utf8")
    (root / "workspaces" / f"{project}.json").write_text(
        json.dumps({"id": project, "name": "Isolated", "codePrefix": "QA"}), encoding="utf8"
    )

    def admin(*args):
        return json.loads(subprocess.check_output([node, exe, *args], env=env, timeout=15))

    common = ("grant", "--project", project, "--root", str(root))
    writer = admin(*common, "--allow-create", "--allow-progress")["grant"]
    peer = admin(*common, "--allow-progress")["grant"]
    params = StdioServerParameters(
        command=node, args=[exe, "serve", "--grant", writer],
        env={"USERPROFILE": str(home), "HOME": str(home)},
    )
    async with stdio_client(params) as (read, write), ClientSession(read, write) as client:
        await client.initialize()
        assert len((await client.list_tools()).tools) == 6
        resume = await client.call_tool("quiver_resume", {})
        assert resume.structuredContent["project"]["id"] == project
        payload = {"requestId": "cross-test", "title": "cross-client", "notes": "hidden"}
        task = (await client.call_tool("quiver_create_task", payload)).structuredContent
        task_id = task["task"]["id"]
        await asyncio.to_thread(
            subprocess.run, [node, str(here / "peer.mjs"), exe, peer, task_id],
            env=env, timeout=20, check=True
        )
        old = await client.call_tool("quiver_update_progress", {
            "taskId": task_id, "ifMatch": task["etag"], "message": "stale"
        })
        assert old.isError and old.structuredContent["error"] == "CONFLICT"
        found = await client.call_tool("quiver_search", {"query": task_id})
        current = found.structuredContent["tasks"][0]
        assert current["revision"] == 2 and "notes" not in current
        assert (await client.call_tool("quiver_create_task", payload)).structuredContent["replayed"]
        assert admin("revoke", "--grant", writer)["revoked"]
        denied = await client.call_tool("quiver_search", {})
        assert denied.isError and denied.structuredContent["error"] == "DENIED"

    files = list((root / "items").glob("*.json"))
    assert len(files) == 1
    notes = json.loads(files[0].read_text(encoding="utf8"))["notes"]
    assert notes.endswith("ts-peer") and "stale" not in notes
    print("PASS: Python create -> TypeScript read and append -> Python stale rejection, replay and revocation")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="quiver-peer-") as tmp:
        asyncio.run(exercise(Path(tmp).resolve()))
