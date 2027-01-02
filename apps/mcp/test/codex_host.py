"""Exercise a real Codex app-server in an isolated trusted repo, without a model turn."""
import argparse
import json
import os
from pathlib import Path
from queue import Queue
import shutil
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
import time


class Codex:
    def __init__(self, exe, cwd, env, *, isolated=True):
        self.n = 0
        self.forms = 0
        self.output = Queue()
        cmd = [exe, "app-server", "--listen", "stdio://"]
        if isolated:
            cmd += ["--disable", "plugins", "--disable", "remote_plugin"]
        self.child = subprocess.Popen(
            cmd, cwd=cwd, env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            encoding="utf8", errors="replace",
        )
        Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.child.stdout:
            try:
                self.output.put(json.loads(line))
            except ValueError:
                pass
        self.output.put(None)

    def close(self):
        self.child.stdin.close()
        try:
            self.child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.child.terminate()
            self.child.wait(timeout=5)

    def send(self, msg):
        self.child.stdin.write(json.dumps(msg) + "\n")
        self.child.stdin.flush()

    def request(self, method, **params):
        self.n += 1
        self.send({"id": self.n, "method": method, "params": params})
        deadline = time.monotonic() + 45
        while True:
            msg = self.output.get(timeout=max(0, deadline - time.monotonic()))
            if msg is None:
                raise RuntimeError("Codex exited during " + method)
            if "method" in msg:
                if "id" in msg:
                    if msg["method"] == "mcpServer/elicitation/request" and msg["params"].get("serverName") == "quiver":
                        self.forms += 1
                        self.send({"id":msg["id"], "result":{"action":"cancel","content":None,"_meta":None}})
                    else:
                        print("Unhandled server request",msg["method"],flush=True)
                        self.send({"id":msg["id"], "error":{"code":-32601,"message":"Not supported"}})
                continue
            if msg.get("id") == self.n:
                if "error" in msg:
                    raise RuntimeError(method + " failed: " + str(msg["error"].get("message", ""))[:180])
                return msg["result"]

    def start(self, cwd):
        self.request("initialize", clientInfo={"name":"quiver_integration","version":"0.3.5"},
                     capabilities={"experimentalApi":True})
        self.send({"method":"initialized"})
        skills = self.request("skills/list", cwds=[str(cwd)], forceReload=True)
        available = {s["name"] for group in skills["data"] for s in group["skills"]
                     if s["name"].startswith("quiver-") and s["enabled"]}
        print("Enabled skills", sorted(available), flush=True)
        assert {"quiver-plan", "quiver-resume"} <= available
        t = self.request("thread/start", cwd=str(cwd), ephemeral=True, sandbox="read-only",
                         approvalPolicy="on-request")
        self.thread = t["thread"]["id"]
        for _ in range(25):
            state = self.request("mcpServerStatus/list", threadId=self.thread, serverName="quiver")
            row = next((s for s in state["data"] if s["name"] == "quiver"), None)
            if row and row.get("tools"):
                return set(row["tools"])
            time.sleep(0.4)
        raise RuntimeError("No Quiver tools. Server registered: " + str(bool(row)))

    def call(self, name, **args):
        result = self.request("mcpServer/tool/call", threadId=self.thread, server="quiver",
                              tool="quiver_" + name, arguments=args)
        return result.get("structuredContent") or json.loads(result["content"][0]["text"])


def inspect(exe, repo, env, project, revoke=None):
    c = Codex(exe, repo, env, isolated=revoke is not None)
    try:
        tools = c.start(repo)
        print("Tools", sorted(tools), flush=True)
        assert tools == {"quiver_" + n for n in ("project_context","resume","today","search")}
        for name in ("project_context", "resume", "today", "search"):
            data = c.call(name)
            assert data["project"]["id"] == project
            if name == "project_context":
                assert not any(data["permissions"].values())
            if "tasks" in data:
                assert all("notes" not in t for t in data["tasks"])
            print(name, "OK", flush=True)
        if revoke:
            assert c.call("search", inbox=True).get("error") == "USAGE"
            assert c.call("search", query="sensitive")["tasks"] == []
            revoke()
            assert c.call("resume").get("error") == "DENIED"
            print("Revocation OK", flush=True)
    finally:
        c.close()


def main(exe, server, home):
    repo, config, data = home/"repo", home/"codex", home/"tasks"
    repo.mkdir()
    config.mkdir()
    subprocess.run(["git","init","-q"], cwd=repo, check=True)
    (data/"workspaces").mkdir(parents=True)
    (data/"items").mkdir()
    project = "ws_01J00000000000000000000001"
    item = "item_01J00000000000000000000001"
    (data/"meta.json").write_text("{}",encoding="utf8")
    (data/"workspaces"/(project+".json")).write_text(
        json.dumps({"name":"Fixture","id":project}),encoding="utf8")
    (data/"items"/(item+".json")).write_text(json.dumps(
        {"id":item,"title":"Sample","workspaceId":project,"revision":1,"notes":"sensitive"}
    ),encoding="utf8")
    node = shutil.which("node")
    assert node
    env = {**os.environ, "CODEX_HOME": str(config), "HOME":str(home), "USERPROFILE":str(home)}
    def admin(*args):
        out = subprocess.check_output([node,server,*args], env=env, timeout=15)
        return json.loads(out)
    grant = admin("grant","--root",data,"--project",project)["grant"]
    (config/"config.toml").write_text(
        '[projects.'+json.dumps(str(repo),ensure_ascii=False)+']\ntrust_level="trusted"\n',encoding="utf8")
    (repo/".codex").mkdir()
    settings = repo/".codex"/"config.toml"
    settings.write_text(
        "[mcp_servers.quiver]\ncommand="+json.dumps(node)+"\nargs="+
        json.dumps([str(server),"serve","--grant",grant],ensure_ascii=False)+
        "\n[mcp_servers.quiver.env]\nUSERPROFILE="+json.dumps(str(home),ensure_ascii=False)+
        "\nHOME="+json.dumps(str(home),ensure_ascii=False)+"\n",encoding="utf8")
    shutil.copytree(server.parent/"skills",repo/".agents"/"skills")
    inspect(exe,repo,env,project,lambda:admin("revoke","--grant",grant))
    c=Codex(exe,repo,env)
    try:
        try:
            tools=c.start(repo)
        except RuntimeError as err:
            if not str(err).startswith("No Quiver tools. Server registered: True"):
                raise
        else:
            assert not tools
        print("Revoked grant unusable after reconnect")
    finally:
        c.close()

    # A separate test grant can request a real Codex confirmation. Always
    # cancel the prompt and verify that the stored record stays untouched.
    review = admin("grant","--root",data,"--project",project,"--allow-review")["grant"]
    settings.write_text(settings.read_text(encoding="utf8").replace(grant,review),encoding="utf8")
    c=Codex(exe,repo,env)
    try:
        assert "quiver_review_action" in c.start(repo)
        preview = c.call("review_action",phase="preview",requestId="test",action="trash",taskIds=[item])
        reply = c.call("review_action",phase="submit",requestId="test",previewId=preview["previewId"])
        assert reply.get("error") == "CANCELLED" and c.forms == 1, "Expected one cancelled Codex form"
        assert json.loads((data/"items"/(item+".json")).read_text(encoding="utf8"))["revision"] == 1
        print("Review",reply["error"],"Codex forms",c.forms,"unchanged",flush=True)
    finally:
        c.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--codex",default="codex")
    parser.add_argument("--server",type=Path,default=Path(__file__).resolve().parents[1]/"dist"/"quiver-mcp.cjs")
    opts=parser.parse_args()
    tmp = TemporaryDirectory(prefix="quiver-host-")
    try:
        main(opts.codex, opts.server.resolve(), Path(tmp.name).resolve())
    finally:
        # Windows helpers can retain a working-directory handle briefly.
        for attempt in range(20):
            try:
                tmp.cleanup()
                break
            except PermissionError:
                if attempt == 19:
                    raise
                time.sleep(0.5)
