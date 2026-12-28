#!/usr/bin/env node
import { StoreWriteError } from "@quiver/core";
import { version } from "../package.json";
import { CliError, help, parse, readInput } from "./args";
import { execute } from "./commands";

const argv = process.argv.slice(2);
const endOfOptions = argv.indexOf("--");
const json = argv
  .slice(0, endOfOptions < 0 ? argv.length : endOfOptions)
  .includes("--json");
function failure(error: unknown) {
  if (error instanceof CliError) return error;
  if (error instanceof StoreWriteError && error.reason !== "corrupt")
    return new CliError("CONFLICT", "数据已更改或正在写入，请重新读取后重试");
  // Never print raw shards, validation details, or host paths to the agent.
  return new CliError(
    "STORAGE",
    "无法读写 Quiver 数据，请检查 --root、目录权限与文件完整性",
  );
}

async function main() {
  try {
    const request = parse(argv);
    const result =
      request.command === "help"
        ? { data: { help }, text: help }
        : request.command === "version"
          ? { data: { version }, text: "Quiver CLI " + version }
          : await execute(await readInput(request));
    const warning = "warning" in result ? result.warning : undefined;
    if (json)
      console.log(
        JSON.stringify({
          schemaVersion: 1,
          ok: true,
          data: result.data,
          warning,
        }),
      );
    else {
      if (warning) console.error(warning);
      console.log(result.text);
    }
  } catch (e) {
    const error = failure(e);
    process.exitCode = error.exitCode;
    if (json)
      console.log(
        JSON.stringify({
          schemaVersion: 1,
          ok: false,
          error: { code: error.code, message: error.message },
        }),
      );
    else console.error(error.code + "  " + error.message);
  }
}
void main();
