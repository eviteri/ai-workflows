import { describe, expect, it } from "vitest"
import { classifyWorkerValidationFailure, FeedbackController } from "./feedback-controller.js"

describe("FeedbackController", () => {
  it("blocks repeated no-progress output without resetting budgets", () => {
    const controller = new FeedbackController(3, 2)
    const input = {
      stepId: "analyze",
      subcheckId: "cell",
      role: "risk_analyzer",
      attemptEpoch: 1,
      rejectedAttemptId: "x",
      effectiveInputDigest: "i",
      rejectionKind: "correctable_output" as const,
      violatedInvariantIds: ["evidence"],
      missingEvidenceIds: [],
      output: { bad: true }
    }

    expect(controller.reject(input).allowedNextAction).toBe("retry_same_step")
    expect(controller.reject({ ...input, rejectedAttemptId: "y" }).allowedNextAction).toBe(
      "blocked"
    )
  })

  it("restores attempt and fingerprint budgets from the ledger history", () => {
    const first = new FeedbackController(3, 2).reject({
      stepId: "analyze",
      subcheckId: "cell",
      role: "risk_analyzer",
      attemptEpoch: 1,
      rejectedAttemptId: "x",
      effectiveInputDigest: "input",
      rejectionKind: "correctable_output",
      violatedInvariantIds: ["schema"],
      missingEvidenceIds: [],
      output: { invalid: true }
    })
    const restored = new FeedbackController(3, 2, [first])

    expect(
      restored.reject({
        stepId: "analyze",
        subcheckId: "cell",
        role: "risk_analyzer",
        attemptEpoch: 1,
        rejectedAttemptId: "y",
        effectiveInputDigest: "input",
        rejectionKind: "correctable_output",
        violatedInvariantIds: ["schema"],
        missingEvidenceIds: [],
        output: { invalid: false }
      })
    ).toMatchObject({ attempt: 2, allowedNextAction: "retry_same_step" })
  })

  it("classifies stale worker bindings as deterministic blockers", () => {
    expect(
      classifyWorkerValidationFailure(new Error("Analysis response binding mismatch"))
    ).toEqual({
      rejectionKind: "deterministic_blocker",
      violatedInvariantIds: ["worker.authoritative_binding"],
      missingEvidenceIds: [],
      message: "Analysis response binding mismatch"
    })
  })
})
