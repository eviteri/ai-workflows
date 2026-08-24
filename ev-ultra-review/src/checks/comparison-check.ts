export interface ComparableCheckExecution {
  commandRequestDigest: string
  environmentDigest: string
  dependencySnapshotDigest: string
  status: "passed" | "failed" | "blocked"
}

export interface ComparisonCheckAssessment {
  comparable: boolean
  differenceAttributableToPatch: boolean
  reason: string
}

export const assessComparisonCheck = (
  base: ComparableCheckExecution,
  head: ComparableCheckExecution
): ComparisonCheckAssessment => {
  if (
    base.commandRequestDigest !== head.commandRequestDigest ||
    base.environmentDigest !== head.environmentDigest ||
    base.dependencySnapshotDigest !== head.dependencySnapshotDigest
  ) {
    return {
      comparable: false,
      differenceAttributableToPatch: false,
      reason: "Base and head check inputs differ."
    }
  }

  if (base.status === "blocked" || head.status === "blocked") {
    return {
      comparable: false,
      differenceAttributableToPatch: false,
      reason: "A comparison side was blocked."
    }
  }

  if (base.status === "passed" && head.status === "failed") {
    return {
      comparable: true,
      differenceAttributableToPatch: true,
      reason: "The same qualified check passes at base and fails at head."
    }
  }

  return {
    comparable: true,
    differenceAttributableToPatch: false,
    reason: "The result pair does not isolate a head-only regression."
  }
}
