import type { VerifiedFinding } from "../domain/artifacts.js";
import { validateOutput } from "../security/redaction.js";

export interface ConventionalComment {
  label: "issue" | "suggestion";
  decoration: "blocking" | "non-blocking";
  subject: string;
  discussion: string;
}

export const renderFindingComment = (finding: VerifiedFinding): ConventionalComment => {
  const comment: ConventionalComment = {
    label: finding.proposedSeverity === "minor" ? "suggestion" : "issue",
    decoration: finding.blocking ? "blocking" : "non-blocking",
    subject: finding.title,
    discussion: `${finding.impact}\n\nEvidence: ${finding.claim}\n\nValidation: ${finding.attemptedDisproof}\n\nSuggested direction: ${finding.remediationDirection}`
  };

  if (comment.label === "suggestion" && comment.decoration === "blocking") {
    throw new Error("Suggestions cannot block");
  }

  if (!comment.subject || /[\r\n:]/.test(comment.subject) || comment.subject.length > 160) {
    throw new Error("Invalid Conventional Comment subject");
  }

  const errors = validateOutput(`${comment.subject}\n${comment.discussion}`);

  if (errors.length) {
    throw new Error(`Unsafe publication output: ${errors.join(",")}`);
  }

  return comment;
};

export const serializeComment = (comment: ConventionalComment): string =>
  `${comment.label} (${comment.decoration}): ${comment.subject}\n\n${comment.discussion}`;
