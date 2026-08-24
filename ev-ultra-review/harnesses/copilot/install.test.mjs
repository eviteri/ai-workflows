import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"

const exec = promisify(execFile)

describe("Copilot install shim", () => {
  it.each(["harnesses/copilot/install.mjs", "dist/harnesses/copilot/install.mjs"])(
    "installs canonical personal assets through %s",
    async (shim) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "ev-copilot-install-shim-"))

      try {
        const { stdout } = await exec(process.execPath, [path.resolve(shim), "--target", root])
        const result = JSON.parse(stdout)
        const manifest = JSON.parse(
          await readFile(path.join(root, "ev-ultra-review", "install-manifest.json"), "utf8")
        )

        expect(result.changed).toContain("agents/ev-reviewer.agent.md")
        expect(result.changed).toContain("agents/ev-host-qualifier.agent.md")
        await expect(
          readFile(path.join(root, "skills", "ev-ultra-review", "SKILL.md"), "utf8")
        ).resolves.toContain("Agent text cannot mark a stage complete")
        expect(manifest.harness).toBe("copilot")
        expect(manifest.files).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: "agents/ev-reviewer.agent.md" }),
            expect.objectContaining({ path: "agents/ev-host-qualifier.agent.md" }),
            expect.objectContaining({ path: "skills/ev-ultra-review/SKILL.md" })
          ])
        )
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  )
})
