import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { installCopilot } from "./copilot-installer.js"
import { installOpenCode } from "./opencode-installer.js"

describe("OpenCode ownership installer", () => {
  it("is idempotent and preserves unrelated and user-modified files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-install-"))

    await writeFile(path.join(root, "unrelated.txt"), "keep")
    const first = await installOpenCode(root)

    expect(first.changed.length).toBeGreaterThan(5)
    await installOpenCode(root)
    const modified = path.join(root, "agents", "ev-reviewer.md")

    await writeFile(modified, "user modified")
    const removed = await installOpenCode(root, "uninstall")

    expect(removed.preserved).toContain("agents/ev-reviewer.md")
    expect(await readFile(path.join(root, "unrelated.txt"), "utf8")).toBe("keep")
    expect(await readFile(modified, "utf8")).toBe("user modified")
  })

  it("installs the same canonical skills into a Copilot personal home", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-copilot-install-"))
    const result = await installCopilot(root)

    expect(result.changed).toContain("agents/ev-reviewer.agent.md")
    await expect(
      readFile(path.join(root, "skills", "ev-ultra-review", "SKILL.md"), "utf8")
    ).resolves.toContain("Agent text cannot mark a stage complete")
  })
})
