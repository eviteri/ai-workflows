import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { installPersonalAssets } from "./personal-assets-installer.js"

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const packageRoot =
  path.basename(moduleDirectory) === "dist"
    ? path.resolve(moduleDirectory, "..")
    : path.resolve(moduleDirectory, "../..")

export const installOpenCode = async (
  targetRoot: string,
  mode: "install" | "uninstall" = "install",
  force = false
): Promise<{ changed: string[]; preserved: string[] }> =>
  installPersonalAssets({ force, harness: "opencode", mode, packageRoot, targetRoot })

export const main = async (args = process.argv.slice(2)): Promise<void> => {
  const targetIndex = args.indexOf("--target")
  const target =
    targetIndex >= 0
      ? args[targetIndex + 1]
      : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "opencode")

  if (!target) {
    throw new Error("--target requires a path")
  }

  const result = await installOpenCode(
    target,
    args.includes("--uninstall") ? "uninstall" : "install",
    args.includes("--force")
  )

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}
