import { execFileSync } from "node:child_process";
import { isBuiltin } from "node:module";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  cpSync,
  existsSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = process.cwd(),
  plugin = join(root, "apps/orca-plugin");
const branch = "orca-plugin-release",
  ref = "refs/heads/" + branch;
const publish = process.argv.includes("--publish");
function run(cmd, args, cwd = root) {
  const s = execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
  if (s) console.log(s);
  return s;
}
const git = (...args) => run("git", args);
const read = (p) => readFileSync(p, "utf8");
const version = JSON.parse(read(join(plugin, "orca-plugin.json"))).version;
const tag = "v" + version;
if (!/^\d+\.\d+\.\d+(-[a-z0-9.-]+)?$/.test(version))
  throw Error("Invalid version");
if (publish && git("status", "--porcelain"))
  throw Error("Commit source changes before publishing");
const source = git("rev-parse", "HEAD");
if (publish && git("ls-remote", "origin", "refs/tags/" + tag))
  throw Error("Tag already exists");
const dir = mkdtempSync(join(tmpdir(), "quiver-release-"));
const stage = (...args) => run("git", args, dir);
try {
  stage("init", "-b", branch);
  stage("config", "core.autocrlf", "false");
  const origin = git("remote", "get-url", "origin");
  stage("remote", "add", "origin", origin);
  const prev = git("ls-remote", "origin", ref).split(/\s/)[0];
  if (prev) {
    stage("fetch", "--no-tags", "origin", ref);
    stage("update-ref", "HEAD", prev);
    const old = JSON.parse(stage("show", "HEAD:orca-plugin.json"));
    if (publish && old.version === version)
      throw Error("Bump manifest version");
  }
  mkdirSync(join(dir, "panel"));
  for (const p of ["orca-plugin.json", "panel/index.html", "README.md"])
    copyFileSync(join(plugin, p), join(dir, p));
  if (existsSync(join(plugin, "images")))
    cpSync(join(plugin, "images"), join(dir, "images"), { recursive: true });
  copyFileSync(join(root, "LICENSE"), join(dir, "LICENSE"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ type: "module", private: true, version, license: "MIT" }) +
      "\n",
  );
  const licenses = new Set();
  for (const worker of [true, false]) {
    const result = await build({
      absWorkingDir: plugin,
      entryPoints: [worker ? "src/worker.ts" : "src/panel.ts"],
      outfile: join(dir, worker ? "dist/worker.js" : "panel/panel.js"),
      platform: worker ? "node" : "browser",
      format: worker ? "esm" : "iife",
      metafile: true,
      bundle: true,
      minify: true,
    });
    for (const output of Object.values(result.metafile.outputs))
      for (const edge of output.imports) {
        if (edge.external && (!worker || !isBuiltin(edge.path)))
          throw Error("External dependency " + edge.path);
      }
    for (const input of Object.keys(result.metafile.inputs)) {
      if (!input.includes("node_modules/")) continue;
      let d = dirname(join(plugin, input));
      while (
        dirname(d) !== d &&
        (!readdirSync(d).includes("package.json") ||
          !JSON.parse(read(join(d, "package.json"))).name)
      )
        d = dirname(d);
      const pkg = JSON.parse(read(join(d, "package.json")));
      if (pkg.name?.startsWith("@quiver/")) continue;
      const license = readdirSync(d).find((n) =>
        /^LICENSE(\.md|\.txt)?$/i.test(n),
      );
      if (!license) throw Error("Missing license " + input);
      licenses.add(
        pkg.name + " " + pkg.version + "\n" + read(join(d, license)),
      );
    }
  }
  writeFileSync(
    join(dir, "THIRD_PARTY_NOTICES.txt"),
    [...licenses].join("\n\n"),
  );
  if (
    typeof (await import(pathToFileURL(join(dir, "dist/worker.js"))))
      .default !== "function"
  )
    throw Error("Invalid worker");
  stage("add", ".");
  stage("commit", "-m", "Quiver Orca " + tag + " from " + source);
  const sha = stage("rev-parse", "HEAD");
  run("orca", ["plugin", "validate", "."], dir);
  run("orca", ["plugin", "check", "."], dir);
  run("orca", ["plugin", "release-entry", ".", "--json"], dir);
  if (publish) {
    git("fetch", "--no-tags", dir, ref);
    git(
      "push",
      "--atomic",
      "origin",
      sha + ":" + ref,
      sha + ":refs/tags/" + tag,
    );
    git("ls-remote", "origin", ref, "refs/tags/" + tag);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
