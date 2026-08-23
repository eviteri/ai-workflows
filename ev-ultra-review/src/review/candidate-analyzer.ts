import type { CandidateFinding, CoverageUnit, Evidence } from "../domain/artifacts.js";
import type { LocalSnapshot } from "../adapters/local-git.js";
import { canonicalDigest } from "../security/canonical-digest.js";

interface Rule {
  id: string;
  pattern: RegExp;
  title: string;
  claim: string;
  impact: string;
  severity: "critical" | "major" | "minor";
  remediation: string;
}

const rules: Rule[] = [
  {
    id: "secret-literal",
    pattern: /^\+.*(?:api[_-]?key|password|secret)\s*[:=]\s*["'][^"']{8,}["']/i,
    title: "Secret material is committed in source",
    claim: "The patch adds a credential-like literal to a tracked file.",
    impact: "Anyone with repository access may obtain and reuse the credential.",
    severity: "critical",
    remediation:
      "Remove and rotate the credential, then load it through the repository's approved secret mechanism."
  },
  {
    id: "empty-catch",
    pattern: /^\+\s*}\s*catch\s*\([^)]*\)\s*{\s*}/,
    title: "Failure is silently discarded",
    claim:
      "The changed path catches an exception without recovery, propagation, or observable failure.",
    impact: "Callers can continue with incomplete state while the original failure is hidden.",
    severity: "major",
    remediation:
      "Handle the expected failure explicitly or preserve it for the caller with appropriate context."
  }
];

export interface AnalysisOutput {
  candidates: CandidateFinding[];
  evidence: Evidence[];
  unitResults: Array<{ unitId: string; candidateIds: string[]; reason: string }>;
}

export const analyzeSnapshot = (snapshot: LocalSnapshot, units: CoverageUnit[]): AnalysisOutput => {
  const candidates: CandidateFinding[] = [];
  const evidence: Evidence[] = [];
  const unitResults = units.map((unit) => ({
    unitId: unit.unitId,
    candidateIds: [] as string[],
    reason:
      unit.disposition === "inspect"
        ? "No rule-backed changed behavior survived candidate filters."
        : unit.reason
  }));
  let currentPath = "";
  let newLine = 0;
  let oldLine = 0;

  for (const line of snapshot.diff.split("\n")) {
    const file = line.match(/^\+\+\+ b\/(.+)$/);

    if (file?.[1]) {
      currentPath = file[1];
    }

    const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);

    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }

    if (!currentPath) {
      continue;
    }

    const changedLine = line.startsWith("+") && !line.startsWith("+++");
    const locationLine = changedLine ? newLine : oldLine;

    if (changedLine) {
      for (const rule of rules) {
        if (rule.pattern.test(line)) {
          const diffEvidenceId = canonicalDigest.json("ev.evidence.diff.v1", {
            currentPath,
            locationLine,
            line
          });
          const contextEvidenceId =
            snapshot.files.find((item) => item.path === currentPath)?.digest ??
            snapshot.scopeDigest;

          evidence.push({
            id: diffEvidenceId,
            kind: "diff",
            summary: line.slice(1, 400),
            artifactId: diffEvidenceId,
            digest: diffEvidenceId,
            sourceSequence: 1,
            schemaVersion: 1,
            location: {
              path: currentPath,
              side: "new",
              line: Math.max(1, locationLine),
              revision:
                snapshot.source.kind === "working_tree"
                  ? { kind: "working_tree", scopeDigest: snapshot.scopeDigest }
                  : { kind: "commit", commitSha: snapshot.headSha }
            }
          });
          evidence.push({
            id: contextEvidenceId,
            kind: "source_context",
            summary: `Accepted immutable content for ${currentPath}`,
            artifactId: contextEvidenceId,
            digest: contextEvidenceId,
            sourceSequence: 1,
            schemaVersion: 1
          });
          const id = canonicalDigest.json(
            "ev.finding.v1",
            { rule: rule.id, currentPath, locationLine, scope: snapshot.scopeDigest },
            "ev.finding.v1"
          );

          candidates.push({
            id,
            title: rule.title,
            location: {
              path: currentPath,
              side: "new",
              line: Math.max(1, locationLine),
              revision:
                snapshot.source.kind === "working_tree"
                  ? { kind: "working_tree", scopeDigest: snapshot.scopeDigest }
                  : { kind: "commit", commitSha: snapshot.headSha }
            },
            claim: rule.claim,
            impact: rule.impact,
            affectedPath: [currentPath],
            proposedSeverity: rule.severity,
            evidenceIds: [diffEvidenceId, contextEvidenceId]
          });
          unitResults
            .find((item) => item.unitId === units.find((unit) => unit.path === currentPath)?.unitId)
            ?.candidateIds.push(id);
        }
      }
    }

    if (!line.startsWith("-")) {
      newLine += 1;
    }

    if (!line.startsWith("+")) {
      oldLine += 1;
    }
  }

  return { candidates, evidence, unitResults };
};

export const remediationFor = (title: string): string =>
  rules.find((rule) => rule.title === title)?.remediation ??
  "Correct the verified changed behavior with the smallest repository-consistent change.";
