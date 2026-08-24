import { canonicalDigest } from "../security/canonical-digest.js"

export interface FeedbackEnvelope {
  stepId: string
  subcheckId: string
  role: string
  attempt: number
  attemptEpoch: number
  rejectedAttemptId: string
  effectiveInputDigest: string
  outputFingerprint: string
  rejectionKind: "correctable_output" | "evidence_gap" | "deterministic_blocker"
  violatedInvariantIds: string[]
  missingEvidenceIds: string[]
  allowedNextAction: "retry_same_step" | "request_evidence" | "blocked"
}

export interface WorkerValidationFailure {
  rejectionKind: FeedbackEnvelope["rejectionKind"]
  violatedInvariantIds: string[]
  missingEvidenceIds: string[]
  message: string
}

const validationMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Worker response validation failed"

export const classifyWorkerValidationFailure = (error: unknown): WorkerValidationFailure => {
  const message = validationMessage(error)
  const normalized = message.toLowerCase()

  if (normalized.includes("blocked required dimension")) {
    return {
      rejectionKind: "deterministic_blocker",
      violatedInvariantIds: ["analysis.required_dimension_blocked"],
      missingEvidenceIds: [],
      message
    }
  }

  if (normalized.includes("output safety")) {
    return {
      rejectionKind: "correctable_output",
      violatedInvariantIds: ["worker.output_safety"],
      missingEvidenceIds: [],
      message
    }
  }

  if (
    normalized.includes("run id") ||
    normalized.includes("review revision") ||
    normalized.includes("packet digest") ||
    normalized.includes("scope") ||
    normalized.includes("harness") ||
    normalized.includes("binding mismatch")
  ) {
    return {
      rejectionKind: "deterministic_blocker",
      violatedInvariantIds: ["worker.authoritative_binding"],
      missingEvidenceIds: [],
      message
    }
  }

  const invariant = normalized.includes("coverage unit")
    ? "analysis.coverage_unit_completeness"
    : normalized.includes("dimension") && normalized.includes("completeness")
      ? "analysis.dimension_completeness"
      : normalized.includes("candidate verification")
        ? "verification.candidate_completeness"
        : normalized.includes("jira criterion")
          ? "verification.jira_criterion_completeness"
          : normalized.includes("evidence")
            ? "worker.evidence_reference"
            : normalized.includes("applicability")
              ? "analysis.compiled_applicability"
              : normalized.includes("confidence")
                ? "verification.minimum_confidence"
                : "worker.response_schema_or_invariant"

  return {
    rejectionKind: "correctable_output",
    violatedInvariantIds: [invariant],
    missingEvidenceIds: [],
    message
  }
}

export class FeedbackController {
  private readonly attempts = new Map<string, number>()
  private readonly expansions = new Map<string, number>()
  private readonly fingerprints = new Map<string, Set<string>>()

  constructor(
    private readonly maxAttempts = 3,
    private readonly maxExpansions = 2,
    history: FeedbackEnvelope[] = []
  ) {
    for (const envelope of history) {
      const key = `${envelope.stepId}:${envelope.subcheckId}`

      this.attempts.set(key, Math.max(this.attempts.get(key) ?? 0, envelope.attempt))
      this.fingerprints.set(
        key,
        new Set([...(this.fingerprints.get(key) ?? []), envelope.outputFingerprint])
      )

      if (envelope.allowedNextAction === "request_evidence") {
        this.expansions.set(key, (this.expansions.get(key) ?? 0) + 1)
      }
    }
  }

  reject(
    input: Omit<FeedbackEnvelope, "attempt" | "outputFingerprint" | "allowedNextAction"> & {
      output: unknown
    }
  ): FeedbackEnvelope {
    const key = `${input.stepId}:${input.subcheckId}`
    const attempt = (this.attempts.get(key) ?? 0) + 1

    this.attempts.set(key, attempt)
    const outputFingerprint = canonicalDigest.json("ev.feedback-output.v1", input.output)
    const seen = this.fingerprints.get(key) ?? new Set<string>()
    const repeated = seen.has(outputFingerprint)

    seen.add(outputFingerprint)
    this.fingerprints.set(key, seen)
    let allowedNextAction: FeedbackEnvelope["allowedNextAction"] = "blocked"

    if (!repeated && attempt < this.maxAttempts && input.rejectionKind === "correctable_output") {
      allowedNextAction = "retry_same_step"
    }

    if (
      !repeated &&
      (this.expansions.get(key) ?? 0) < this.maxExpansions &&
      input.rejectionKind === "evidence_gap"
    ) {
      allowedNextAction = "request_evidence"
      this.expansions.set(key, (this.expansions.get(key) ?? 0) + 1)
    }

    const { output: _, ...rest } = input

    return { ...rest, attempt, outputFingerprint, allowedNextAction }
  }
}
