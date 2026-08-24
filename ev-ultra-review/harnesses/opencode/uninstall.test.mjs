import { execFile } from "node:child_process"
import { access, mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { installOpenCode } from "../../src/installers/opencode-installer.js"

const exec = promisify(execFile)

describe("OpenCode uninstall shim", () => {
  it.each(["harnesses/opencode/uninstall.mjs", "dist/harnesses/opencode/uninstall.mjs"])(
    "removes unchanged EV-owned global assets through %s",
    async (shim) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "ev-opencode-shim-"))

      await installOpenCode(root)
      await exec(process.execPath, [path.resolve(shim), "--target", root])

      await expect(access(path.join(root, "agents", "ev-reviewer.md"))).rejects.toMatchObject({
        code: "ENOENT"
      })
      await expect(access(path.join(root, "agents", "ev-host-qualifier.md"))).rejects.toMatchObject(
        { code: "ENOENT" }
      )
      await expect(access(path.join(root, "commands", "ev-qualify.md"))).rejects.toMatchObject({
        code: "ENOENT"
      })
    }
  )
})
