import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stageHarnessPackages } from "./harness-packager.mjs";

describe("harness package staging", () => {
  it("stages one canonical skill source into both native host layouts", async () => {
    const outputRoot = await mkdtemp(path.join(os.tmpdir(), "ev-harness-packages-"));

    try {
      const { copilotPackage, openCodePackage } = await stageHarnessPackages({
        workspaceRoot: process.cwd(),
        outputRoot
      });
      const skill = path.join("ev-codebase-context", "SKILL.md");
      const canonical = await readFile(path.join("shared", "skills", skill), "utf8");
      const copilot = await readFile(path.join(copilotPackage, "skills", skill), "utf8");
      const openCode = await readFile(
        path.join(openCodePackage, ".opencode", "skills", skill),
        "utf8"
      );

      expect(copilot).toBe(canonical);
      expect(openCode).toBe(canonical);
      await expect(readFile(path.join(copilotPackage, "plugin.json"), "utf8")).resolves.toContain(
        '"skills": "./skills"'
      );
      await expect(
        readFile(path.join(openCodePackage, ".opencode", "agents", "ev-reviewer.md"), "utf8")
      ).resolves.toContain("mode: primary");
    } finally {
      await rm(outputRoot, { recursive: true, force: true });
    }
  });
});
