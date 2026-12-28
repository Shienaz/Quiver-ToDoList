import { build } from "esbuild";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isBuiltin } from "node:module";
import {
  copyFileSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
} from "node:fs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(root, "apps", "cli");
const out = join(cli, "dist");
const read = (file) => readFileSync(file, "utf8");
const { version, name, engines } = JSON.parse(read(join(cli, "package.json")));
const result = await build({
  absWorkingDir: root,
  entryPoints: [join(cli, "src", "main.ts")],
  outfile: join(out, "quiver.cjs"),
  format: "cjs",
  platform: "node",
  target: "node22",
  bundle: true,
  metafile: true,
});
for (const output of Object.values(result.metafile.outputs))
  for (const edge of output.imports)
    if (edge.external && !isBuiltin(edge.path))
      throw Error("External CLI dependency " + edge.path);

const packages = new Map();
for (const filename of Object.keys(result.metafile.inputs)) {
  if (!filename.includes("node_modules/")) continue;
  let dir = dirname(resolve(root, filename));
  while (dir !== dirname(dir)) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = JSON.parse(read(pkgPath));
      if (pkg.name) {
        const license = readdirSync(dir).find((f) =>
          /^LICENSE(\.md|\.txt)?$/i.test(f),
        );
        if (!license) throw Error("Missing license for " + pkg.name);
        packages.set(pkg.name + " " + pkg.version, read(join(dir, license)));
        break;
      }
    }
    dir = dirname(dir);
  }
}
if (!packages.size) throw Error("Missing bundled licenses");
writeFileSync(
  join(out, "THIRD_PARTY_NOTICES.txt"),
  [...packages]
    .sort()
    .map(([key, s]) => key + "\n" + s)
    .join("\n\n"),
);
copyFileSync(join(root, "LICENSE"), join(out, "LICENSE"));
copyFileSync(join(cli, "README.md"), join(out, "README.md"));
const manifest = {
  name,
  version,
  engines,
  license: "MIT",
  private: true,
  bin: { quiver: "quiver.cjs" },
  files: ["quiver.cjs", "THIRD_PARTY_NOTICES.txt", "LICENSE", "README.md"],
};
writeFileSync(
  join(out, "package.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log(
  "Quiver CLI " + version + " · " + packages.size + " bundled licenses",
);
