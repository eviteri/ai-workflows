import path from "node:path";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { validateSkillBundle } from "./skill-bundle-resolver.js";

const skills = ["ev-codebase-context", "ev-finding-verification"];

describe("skill bundle resolver", () => {
  for (const name of skills) {
    it(`validates the ${name} canonical bundle`, async () => {
      const bundle = await validateSkillBundle(path.resolve("skills", name), name);
      expect(bundle.name).toBe(name);
      expect(bundle.referencePaths.length).toBeGreaterThan(0);
    });
  }

  it("does not introduce duplicate Jira, Bitbucket, or presentation skills", () => {
    expect(skills.some((name) => /jira|bitbucket|presentation/.test(name))).toBe(false);
  });

  it("keeps Copilot plugin skill bundles identical to the canonical bundles", async () => {
    const files = [
      "ev-codebase-context/SKILL.md",
      "ev-codebase-context/references/context-selection.md",
      "ev-finding-verification/SKILL.md",
      "ev-finding-verification/references/evidence-contract.md"
    ];

    for (const file of files) {
      const [canonical, packaged] = await Promise.all([
        readFile(path.resolve("skills", file), "utf8"),
        readFile(path.resolve("harnesses", "copilot", "skills", file), "utf8")
      ]);
      expect(packaged, `${file} drifted from its canonical skill`).toBe(canonical);
    }
  });
});
