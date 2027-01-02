// Run after pnpm test, which builds both standalone packages.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "quiver-offline-"));
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const version = json("apps/desktop/src-tauri/tauri.conf.json").version;
const windows = process.platform === "win32";
const npmCli = join(
  dirname(process.execPath),
  "node_modules/npm/bin/npm-cli.js",
);
const npm = (...args) =>
  execFileSync(
    windows ? process.execPath : "npm",
    windows ? [npmCli, ...args] : args,
    {
      cwd: tmp,
      encoding: "utf8",
      env: {
        ...process.env,
        npm_config_offline: "true",
        npm_config_ignore_scripts: "true",
      },
    },
  );
try {
  assert.equal(json("apps/orca-plugin/orca-plugin.json").version, version);
  const packages = ["cli", "mcp"].map((app) => {
    const dir = resolve("apps", app, "dist");
    const [packed] = JSON.parse(npm("pack", dir, "--json"));
    assert.equal(packed.name, "@quiver/" + app);
    assert.equal(packed.version, version);
    const files = [
      "LICENSE",
      "THIRD_PARTY_NOTICES.txt",
      "README.md",
      "package.json",
    ];
    if (app === "mcp") {
      files.push("quiver-mcp.cjs");
      for (const name of ["quiver-plan", "quiver-resume"]) {
        files.push(
          "skills/" + name + "/SKILL.md",
          "skills/" + name + "/agents/openai.yaml",
        );
      }
    } else files.push("quiver.cjs");
    assert.deepEqual(packed.files.map((f) => f.path).sort(), files.sort());
    return {
      dir,
      name: packed.name,
      filename: packed.filename,
      expected: files,
    };
  });
  npm(
    "install",
    "--prefix",
    ".",
    "--no-audit",
    "--no-fund",
    ...packages.map((p) => "./" + p.filename),
  );
  for (const p of packages) {
    const dir = join(tmp, "node_modules", p.name);
    for (const f of p.expected)
      assert(
        readFileSync(join(dir, f)).equals(readFileSync(join(p.dir, f))),
        f,
      );
    const manifest = json(join(dir, "package.json"));
    assert.equal(manifest.dependencies, undefined);
    const [file] = Object.values(manifest.bin);
    const output = execFileSync(
      process.execPath,
      [join(dir, file), "--version"],
      { cwd: tmp, encoding: "utf8" },
    );
    assert(output.includes(version));
    console.log(p.name, version, p.expected.length, "files verified");
  }
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
