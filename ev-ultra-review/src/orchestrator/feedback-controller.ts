import { canonicalDigest } from "../security/canonical-digest.js";

export interface FeedbackEnvelope {
  stepId: string;
  subcheckId: string;
  role: string;
  attempt: number;
  attemptEpoch: number;
  rejectedAttemptId: string;
  effectiveInputDigest: string;
  outputFingerprint: string;
  rejectionKind: "correctable_output" | "evidence_gap" | "deterministic_blocker";
  violatedInvariantIds: string[];
  missingEvidenceIds: string[];
  allowedNextAction: "retry_same_step" | "request_evidence" | "blocked";
}

export class FeedbackController {
  private readonly attempts = new Map<string, number>();
  private readonly expansions = new Map<string, number>();
  private readonly fingerprints = new Map<string, Set<string>>();

  constructor(
    private readonly maxAttempts = 3,
    private readonly maxExpansions = 2
  ) {}

  reject(
    input: Omit<FeedbackEnvelope, "attempt" | "outputFingerprint" | "allowedNextAction"> & {
      output: unknown;
    }
  ): FeedbackEnvelope {
    const key = `${input.stepId}:${input.subcheckId}`;
    const attempt = (this.attempts.get(key) ?? 0) + 1;

    this.attempts.set(key, attempt);
    const outputFingerprint = canonicalDigest.json("ev.feedback-output.v1", input.output);
    const seen = this.fingerprints.get(key) ?? new Set<string>();
    const repeated = seen.has(outputFingerprint);

    seen.add(outputFingerprint);
    this.fingerprints.set(key, seen);
    let allowedNextAction: FeedbackEnvelope["allowedNextAction"] = "blocked";

    if (!repeated && attempt < this.maxAttempts && input.rejectionKind === "correctable_output") {
      allowedNextAction = "retry_same_step";
    }

    if (
      !repeated &&
      (this.expansions.get(key) ?? 0) < this.maxExpansions &&
      input.rejectionKind === "evidence_gap"
    ) {
      allowedNextAction = "request_evidence";
      this.expansions.set(key, (this.expansions.get(key) ?? 0) + 1);
    }

    const { output: _, ...rest } = input;

    return { ...rest, attempt, outputFingerprint, allowedNextAction };
  }
}
