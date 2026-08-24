import { execFile } from "node:child_process"
import { access, mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { installCopilot } from "../../src/installers/copilot-installer.js"

const exec = promisify(execFile)

describe("Copilot uninstall shim", () => {
  it.each(["harnesses/copilot/uninstall.mjs", "dist/harnesses/copilot/uninstall.mjs"])(
    "removes unchanged EV-owned personal assets through %s",
    async (shim) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "ev-copilot-shim-"))

      await installCopilot(root)
      await exec(process.execPath, [path.resolve(shim), "--target", root])

      await expect(access(path.join(root, "agents", "ev-reviewer.agent.md"))).rejects.toMatchObject(
        {
          code: "ENOENT"
        }
      )
      await expect(
        access(path.join(root, "agents", "ev-host-qualifier.agent.md"))
      ).rejects.toMatchObject({ code: "ENOENT" })
    }
  )
})
