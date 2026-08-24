import { execFile } from "node:child_process"
import { access, mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { installCopilot } from "../../src/installers/copilot-installer.js"

const exec = promisify(execFile)

describe("Copilot uninstall shim", () => {
  it("removes unchanged EV-owned personal assets", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-copilot-shim-"))

    await installCopilot(root)
    await exec(process.execPath, [
      path.resolve("harnesses/copilot/uninstall.mjs"),
      "--target",
      root
    ])

    await expect(access(path.join(root, "agents", "ev-reviewer.agent.md"))).rejects.toMatchObject({
      code: "ENOENT"
    })
  })
})
