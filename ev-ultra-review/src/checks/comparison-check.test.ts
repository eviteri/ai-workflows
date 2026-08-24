import { describe, expect, it } from "vitest"
import { assessComparisonCheck, type ComparableCheckExecution } from "./comparison-check.js"

const execution = (
  status: ComparableCheckExecution["status"],
  overrides: Partial<ComparableCheckExecution> = {}
): ComparableCheckExecution => ({
  commandRequestDigest: "command",
  environmentDigest: "environment",
  dependencySnapshotDigest: "dependencies",
  status,
  ...overrides
})

describe("assessComparisonCheck", () => {
  it("attributes only a comparable base-pass/head-fail pair to the patch", () => {
    expect(assessComparisonCheck(execution("passed"), execution("failed"))).toMatchObject({
      comparable: true,
      differenceAttributableToPatch: true
    })
  })

  it("blocks attribution when command, environment, or dependencies drift", () => {
    expect(
      assessComparisonCheck(
        execution("passed"),
        execution("failed", { environmentDigest: "changed" })
      )
    ).toMatchObject({ comparable: false, differenceAttributableToPatch: false })
  })
})
