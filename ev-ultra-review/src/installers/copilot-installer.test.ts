import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { installCopilot } from "./copilot-installer.js"

describe("Copilot ownership installer", () => {
  it("installs personal agents and the canonical EV skills", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-copilot-install-"))
    const result = await installCopilot(root)

    expect(result.changed).toContain("agents/ev-reviewer.agent.md")
    await expect(
      readFile(path.join(root, "skills", "ev-ultra-review", "SKILL.md"), "utf8")
    ).resolves.toContain("Agent text cannot mark a stage complete")
  })

  it("preserves a user-modified owned agent during uninstall", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-copilot-uninstall-"))

    await installCopilot(root)
    const agent = path.join(root, "agents", "ev-reviewer.agent.md")

    await writeFile(agent, "user modified")
    const result = await installCopilot(root, "uninstall")

    expect(result.preserved).toContain("agents/ev-reviewer.agent.md")
    expect(await readFile(agent, "utf8")).toBe("user modified")
  })
})
