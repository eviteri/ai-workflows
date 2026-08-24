import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { stageHarnessPackages } from "./harness-packager.mjs"

describe("harness package staging", () => {
  it("stages one canonical skill source into both native host layouts", async () => {
    const outputRoot = await mkdtemp(path.join(os.tmpdir(), "ev-harness-packages-"))

    try {
      const { copilotPackage, openCodePackage } = await stageHarnessPackages({
        workspaceRoot: process.cwd(),
        outputRoot
      })
      const skill = path.join("ev-codebase-context", "SKILL.md")
      const canonical = await readFile(path.join("shared", "skills", skill), "utf8")
      const copilot = await readFile(path.join(copilotPackage, "skills", skill), "utf8")
      const openCode = await readFile(path.join(openCodePackage, "skills", skill), "utf8")

      expect(copilot).toBe(canonical)
      expect(openCode).toBe(canonical)
      await expect(
        readFile(path.join(openCodePackage, "agents", "ev-reviewer.md"), "utf8")
      ).resolves.toContain("mode: primary")
      await expect(
        readFile(path.join(copilotPackage, "agents", "ev-reviewer.agent.md"), "utf8")
      ).resolves.toContain("name: ev-reviewer")
      await expect(
        readFile(path.join(copilotPackage, "agents", "ev-host-qualifier.agent.md"), "utf8")
      ).resolves.toContain("name: ev-host-qualifier")
      await expect(
        readFile(path.join(openCodePackage, "agents", "ev-host-qualifier.md"), "utf8")
      ).resolves.toContain("mode: primary")
      await expect(
        readFile(path.join(openCodePackage, "commands", "ev-qualify.md"), "utf8")
      ).resolves.toContain("agent: ev-host-qualifier")
      expect(await readdir(copilotPackage)).toEqual(["agents", "skills"])
      expect(await readdir(openCodePackage)).toEqual(["agents", "commands", "skills"])
      await expect(
        readFile(path.join(path.dirname(copilotPackage), "install.mjs"), "utf8")
      ).resolves.toBe(
        'import { main } from "../../copilotInstaller.js"\n\nawait main(process.argv.slice(2))\n'
      )
      await expect(
        readFile(path.join(path.dirname(copilotPackage), "uninstall.mjs"), "utf8")
      ).resolves.toContain('await main(["--uninstall",')
      await expect(
        readFile(path.join(path.dirname(openCodePackage), "install.mjs"), "utf8")
      ).resolves.toContain('from "../../opencodeInstaller.js"')
      await expect(
        readFile(path.join(path.dirname(openCodePackage), "uninstall.mjs"), "utf8")
      ).resolves.toContain('await main(["--uninstall",')
      expect(await readdir(path.dirname(copilotPackage))).toEqual([
        "home",
        "install.mjs",
        "uninstall.mjs"
      ])
      expect(await readdir(path.dirname(openCodePackage))).toEqual([
        "home",
        "install.mjs",
        "uninstall.mjs"
      ])
    } finally {
      await rm(outputRoot, { recursive: true, force: true })
    }
  })
})
