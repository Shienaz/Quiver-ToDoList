#!/usr/bin/env node
import { parseArgs } from "node:util";
import { version } from "../package.json";
import { Access, grant } from "./access";
import { serve } from "./server";

const usage = [
  "Quiver MCP " + version + " · 本机 stdio",
  "grant --project ws_… [--root 绝对路径] [--allow-create] [--allow-progress] [--allow-notes] [--allow-resources] [--allow-review] [--retention-days 30]",
  "serve --grant 授权ID",
  "revoke --grant 授权ID",
  "audit --grant 授权ID [--clear]",
].join("\n");
async function main([command, ...args]: string[]) {
  if (command === "--version") return console.log(version);
  if (!command || command === "--help") return console.log(usage);
  if (command === "grant") {
    const { values: v } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        root: { type: "string" },
        "allow-create": { type: "boolean" },
        "allow-progress": { type: "boolean" },
        "allow-review": { type: "boolean" },
        "allow-notes": { type: "boolean" },
        "allow-resources": { type: "boolean" },
        "retention-days": { type: "string" },
      },
    });
    const out = await grant({
      projectId: v.project ?? "",
      root: v.root,
      create: !!v["allow-create"],
      progress: !!v["allow-progress"],
      review: !!v["allow-review"],
      notes: !!v["allow-notes"],
      resources: !!v["allow-resources"],
      days: Number(v["retention-days"] ?? 30),
    });
    console.log(JSON.stringify(out));
    return;
  }
  const { values: v } = parseArgs({
    args,
    options: { grant: { type: "string" }, clear: { type: "boolean" } },
  });
  if (v.clear && command !== "audit") throw Error();
  const access = new Access(v.grant ?? "");
  if (command === "serve") return serve(access);
  if (command === "audit") return access.history(!!v.clear);
  if (command === "revoke") {
    await access.revoke();
    console.log(JSON.stringify({ revoked: true }));
    return;
  }
  throw Error();
}
main(process.argv.slice(2)).catch(() => {
  console.error(
    "Quiver MCP 无法启动或完成操作。请在本机检查授权、项目 ID 与参数。",
  );
  process.exitCode = 1;
});
