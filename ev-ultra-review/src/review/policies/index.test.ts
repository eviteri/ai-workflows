import { describe, expect, it } from "vitest"
import { POLICY_PACK_MANIFESTS, resolveDimensionPlan } from "./index.js"
const profile = {
  scopeDigest: "s",
  detections: [
    { detectorId: "extension-v1", kind: "language" as const, value: "java", evidenceIds: ["e"] }
  ],
  packageRoots: ["."],
  instructionEvidenceIds: [],
  commands: [],
  profileDigest: "p"
}

describe("review policy resolver", () => {
  it("activates overlapping Java API data and dependency packs", () => {
    const unit = {
      unitId: "u",
      unitKind: "hunk" as const,
      path: "src/api/UserRepository.java",
      disposition: "inspect" as const,
      reason: "change",
      evidenceIds: ["e"]
    }
    const packs = new Set(
      resolveDimensionPlan([unit], profile).items.map((item) => item.policyPackId)
    )

    expect(packs).toEqual(new Set(["baseline", "java", "api", "data"]))
  })
  it("does not invent framework packs for unknown text", () => {
    const unit = {
      unitId: "u",
      unitKind: "hunk" as const,
      path: "notes.txt",
      disposition: "inspect" as const,
      reason: "change",
      evidenceIds: ["e"]
    }
    const packs = new Set(
      resolveDimensionPlan([unit], { ...profile, detections: [] }).items.map(
        (item) => item.policyPackId
      )
    )

    expect(packs).toEqual(new Set(["baseline"]))
  })

  it("does not classify every TypeScript service as frontend", () => {
    const unit = {
      unitId: "u",
      unitKind: "hunk" as const,
      path: "src/services/token.ts",
      disposition: "inspect" as const,
      reason: "change",
      evidenceIds: ["e"]
    }
    const result = resolveDimensionPlan([unit], { ...profile, detections: [] })

    expect(new Set(result.items.map((item) => item.policyPackId))).toEqual(new Set(["baseline"]))
  })

  it.each([
    ["src/components/Login.tsx", ["baseline", "frontend"]],
    ["src/api/UserController.java", ["baseline", "java", "api"]],
    ["android/app/src/MainActivity.kt", ["baseline", "mobile"]],
    ["db/migrations/001.sql", ["baseline", "data"]],
    ["packages/app/package.json", ["baseline", "dependencies"]],
    ["cmd/worker/main.go", ["baseline"]],
    ["src/service.py", ["baseline"]]
  ])("resolves deterministic packs for %s", (path, expected) => {
    const result = resolveDimensionPlan(
      [
        {
          unitId: `unit:${path}`,
          unitKind: "hunk",
          path,
          disposition: "inspect",
          reason: "fixture",
          evidenceIds: ["e"]
        }
      ],
      { ...profile, detections: [] }
    )

    expect(new Set(result.items.map((item) => item.policyPackId))).toEqual(new Set(expected))
    expect(result.manifests.map((manifest) => manifest.policyPackId).sort()).toEqual(
      [...expected].sort()
    )
  })

  it("pins a digest and applicability predicate for every available policy pack", () => {
    expect(
      Object.values(POLICY_PACK_MANIFESTS).every(
        (manifest) =>
          manifest.definitionDigest.length === 64 &&
          manifest.applicabilityPredicateId.startsWith("ev.policy-applicability.")
      )
    ).toBe(true)
  })
})
