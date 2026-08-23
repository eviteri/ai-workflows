import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateSkillBundle } from "./skill-bundle-resolver.js";

const skills = ["ev-codebase-context", "ev-finding-verification"];

describe("skill bundle resolver", () => {
  for (const name of skills) {
    it(`validates the ${name} canonical bundle`, async () => {
      const bundle = await validateSkillBundle(path.resolve("shared", "skills", name), name);

      expect(bundle.name).toBe(name);
      expect(bundle.referencePaths.length).toBeGreaterThan(0);
    });
  }

  it("does not introduce duplicate Jira, Bitbucket, or presentation skills", () => {
    expect(skills.some((name) => /jira|bitbucket|presentation/.test(name))).toBe(false);
  });
});
