import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
const exec = promisify(execFile);
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const root =
  path.basename(moduleDirectory) === "dist"
    ? path.resolve(moduleDirectory, "..")
    : path.resolve(moduleDirectory, "../..");

export const main = async (args = process.argv.slice(2)): Promise<void> => {
  if (args.includes("--smoke")) {
    const manifest = await import("node:fs/promises").then(({ readFile }) =>
      readFile(path.join(root, "dist", "manifest.json"), "utf8")
    );

    JSON.parse(manifest);
    process.stdout.write(
      "Copilot package manifest valid; live plugin-manager smoke requires installed qualified Copilot CLI.\n"
    );

    return;
  }

  const operation = args.includes("--uninstall")
    ? "uninstall"
    : args.includes("--update")
      ? "update"
      : "install";
  const pluginPath = path.join(root, "dist", "harnesses", "copilot", "package");
  const argv = ["plugin", operation, operation === "uninstall" ? "ev-ultra-review" : pluginPath];
  const before = await exec("copilot", ["plugin", "list"], { encoding: "utf8" });

  await exec("copilot", argv, { encoding: "utf8" });
  const after = await exec("copilot", ["plugin", "list"], { encoding: "utf8" });

  if (before.stdout === after.stdout && operation !== "update") {
    throw new Error("Copilot plugin inventory did not change as expected");
  }

  process.stdout.write(after.stdout);
};
