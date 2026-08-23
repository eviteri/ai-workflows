import { describe, expect, it } from "vitest";
import { resolveDimensionPlan } from "./index.js";
const profile = {
  scopeDigest: "s",
  detections: [
    { detectorId: "extension-v1", kind: "language" as const, value: "java", evidenceIds: ["e"] }
  ],
  packageRoots: ["."],
  instructionEvidenceIds: [],
  commands: [],
  profileDigest: "p"
};

describe("review policy resolver", () => {
  it("activates overlapping Java API data and dependency packs", () => {
    const unit = {
      unitId: "u",
      unitKind: "hunk" as const,
      path: "src/api/UserRepository.java",
      disposition: "inspect" as const,
      reason: "change",
      evidenceIds: ["e"]
    };
    const packs = new Set(
      resolveDimensionPlan([unit], profile).items.map((item) => item.policyPackId)
    );

    expect(packs).toEqual(new Set(["baseline", "java", "api", "data"]));
  });
  it("does not invent framework packs for unknown text", () => {
    const unit = {
      unitId: "u",
      unitKind: "hunk" as const,
      path: "notes.txt",
      disposition: "inspect" as const,
      reason: "change",
      evidenceIds: ["e"]
    };
    const packs = new Set(
      resolveDimensionPlan([unit], { ...profile, detections: [] }).items.map(
        (item) => item.policyPackId
      )
    );

    expect(packs).toEqual(new Set(["baseline"]));
  });
});
