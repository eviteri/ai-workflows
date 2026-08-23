import { describe, expect, it } from "vitest";
import { FeedbackController } from "./feedback-controller.js";
describe("FeedbackController", () => {
  it("blocks repeated no-progress output without resetting budgets", () => {
    const controller = new FeedbackController(3, 2);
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
    };

    expect(controller.reject(input).allowedNextAction).toBe("retry_same_step");
    expect(controller.reject({ ...input, rejectedAttemptId: "y" }).allowedNextAction).toBe(
      "blocked"
    );
  });
});
