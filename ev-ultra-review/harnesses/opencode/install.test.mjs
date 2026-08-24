import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"

const exec = promisify(execFile)

describe("OpenCode install shim", () => {
  it.each(["harnesses/opencode/install.mjs", "dist/harnesses/opencode/install.mjs"])(
    "installs canonical global assets through %s",
    async (shim) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "ev-opencode-install-shim-"))

      try {
        const { stdout } = await exec(process.execPath, [path.resolve(shim), "--target", root])
        const result = JSON.parse(stdout)
        const manifest = JSON.parse(
          await readFile(path.join(root, "ev-ultra-review", "install-manifest.json"), "utf8")
        )

        expect(result.changed).toContain("agents/ev-reviewer.md")
        expect(result.changed).toContain("agents/ev-host-qualifier.md")
        expect(result.changed).toContain("commands/ev-qualify.md")
        await expect(
          readFile(path.join(root, "skills", "ev-ultra-review", "SKILL.md"), "utf8")
        ).resolves.toContain("Agent text cannot mark a stage complete")
        await expect(
          readFile(path.join(root, "commands", "ev-review.md"), "utf8")
        ).resolves.toContain("ev-reviewer")
        await expect(
          readFile(path.join(root, "commands", "ev-qualify.md"), "utf8")
        ).resolves.toContain("ev-host-qualifier")
        expect(manifest.harness).toBe("opencode")
        expect(manifest.files).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ path: "agents/ev-reviewer.md" }),
            expect.objectContaining({ path: "agents/ev-host-qualifier.md" }),
            expect.objectContaining({ path: "commands/ev-review.md" }),
            expect.objectContaining({ path: "commands/ev-qualify.md" }),
            expect.objectContaining({ path: "skills/ev-ultra-review/SKILL.md" })
          ])
        )
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  )
})
