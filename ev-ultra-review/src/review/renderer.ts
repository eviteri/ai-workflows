import type { VerifiedFinding } from "../domain/artifacts.js";

export interface ReviewResult {
  runId: string;
  source: string;
  scopeDigest: string;
  baseSha?: string;
  headSha: string;
  intent: string;
  findings: VerifiedFinding[];
  checks: Array<{ status: string; command?: string; reason: string }>;
  coverage: {
    total: number;
    inspected: number;
    excluded: number;
    unsupported: number;
    dimensions: number;
  };
  limitations: string[];
  reviewDigest: string;
}

export const renderMarkdown = (result: ReviewResult): string => {
  const counts = { critical: 0, major: 0, minor: 0 };

  result.findings.forEach((item) => (counts[item.proposedSeverity] += 1));
  const lines = [
    "## Review Summary",
    "",
    result.findings.length
      ? `${result.findings.length} evidence-backed finding(s) survived verification.`
      : "No verified findings were found within the completed review coverage.",
    "",
    `**Scope:** ${result.source} · head ${result.headSha}`,
    `**Intent:** ${result.intent}`,
    `**Validated findings:** 🔴 ${counts.critical} critical · 🟡 ${counts.major} major · 🔵 ${counts.minor} minor`,
    `**Blocking eligible:** ${result.findings.filter((item) => item.blocking).length}`,
    `**Checks:** ${result.checks.length ? result.checks.map((item) => item.status).join(", ") : "no commands executed"}`,
    "",
    "## Findings",
    ""
  ];

  if (!result.findings.length) {
    lines.push("No findings survived verification.", "");
  }

  for (const finding of result.findings) {
    lines.push(
      `### ${finding.proposedSeverity.toUpperCase()} — ${finding.title}`,
      "",
      `**Location:** \`${finding.location.path}:${finding.location.line}\``,
      `**Impact:** ${finding.impact}`,
      `**Evidence:** ${finding.claim}`,
      `**Validation:** ${finding.attemptedDisproof}`,
      `**Blocking:** ${finding.blocking ? "yes" : "no"}`,
      `**Suggested direction:** ${finding.remediationDirection}`,
      ""
    );
  }

  lines.push(
    "## Validation performed",
    "",
    ...(result.checks.length
      ? result.checks.map(
          (item) => `- ${item.status.toUpperCase()} — ${item.command ?? "check"}: ${item.reason}`
        )
      : [
          "- NOT APPLICABLE — No repository command was executed; command policy requires an independently trusted sandbox request."
        ]),
    "",
    "## Coverage and limitations",
    "",
    `- ${result.coverage.inspected}/${result.coverage.total} change units inspected; ${result.coverage.excluded} excluded; ${result.coverage.unsupported} unsupported.`,
    `- ${result.coverage.dimensions} policy-dimension dispositions recorded.`,
    ...result.limitations.map((item) => `- ${item}`),
    "",
    "## Audit",
    "",
    `Run \`${result.runId}\` · workflow 1.0.0 · review digest \`${result.reviewDigest}\``,
    ""
  );

  return `${lines.join("\n")}\n`;
};
