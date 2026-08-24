import { describe, expect, it } from "vitest"
import {
  createAnalysisPacket,
  createAnalysisResponse,
  createVerificationPacket,
  createVerificationResponse,
  validateAnalysisResponse,
  validateVerificationResponse
} from "./worker-artifact.js"

const digest = "a".repeat(64)
const provenance = {
  harness: "copilot" as const,
  agentRole: "ev-risk-analyzer" as const,
  invocationId: "analysis-1",
  capturedAt: "2026-08-23T12:00:00.000Z"
}
const evidence = {
  id: digest,
  kind: "diff" as const,
  summary: "The committed diff was inspected.",
  artifactId: digest,
  digest,
  sourceSequence: 1,
  schemaVersion: 1
}

const packet = createAnalysisPacket({
  schemaVersion: 1,
  kind: "analysis_packet",
  runId: "run-1",
  reviewRevision: 1,
  harness: "copilot",
  scopeDigest: digest,
  attemptEpoch: 1,
  fencingToken: "00000000-0000-4000-8000-000000000001",
  committedThroughSequence: 1,
  coveragePlanDigest: digest,
  dimensionPlanDigest: digest,
  context: { diff: "", files: [] },
  units: [{ unitId: "unit-1", path: "app.ts", disposition: "inspect", evidenceIds: [] }],
  dimensionPlanItems: [
    {
      planItemId: "plan-1",
      coverageUnitId: "unit-1",
      policyPackId: "baseline",
      dimensionId: "correctness",
      applicability: "required",
      evidenceIds: []
    }
  ],
  jiraIssueKeys: [],
  jiraCriteria: []
})

describe("harness worker artifacts", () => {
  it("accepts a complete digest-bound analysis response", () => {
    const response = createAnalysisResponse({
      schemaVersion: 1,
      kind: "analysis_response",
      runId: packet.runId,
      reviewRevision: 1,
      packetDigest: packet.packetDigest,
      attemptEpoch: packet.attemptEpoch,
      fencingToken: packet.fencingToken,
      provenance,
      unitResults: [
        {
          unitId: "unit-1",
          candidateIds: [],
          evidenceIds: [digest],
          disposition: "no_finding",
          reason: "No falsifiable defect survived analysis."
        }
      ],
      dimensionResults: [
        {
          planItemId: "plan-1",
          status: "checked",
          evidenceIds: [digest],
          candidateIds: [],
          reason: "The required dimension was inspected."
        }
      ],
      candidates: [],
      evidence: [evidence]
    })

    expect(validateAnalysisResponse(packet, response)).toEqual(response)
  })

  it("rejects missing coverage and stale packet bindings", () => {
    const response = createAnalysisResponse({
      schemaVersion: 1,
      kind: "analysis_response",
      runId: packet.runId,
      reviewRevision: 1,
      packetDigest: digest,
      attemptEpoch: packet.attemptEpoch,
      fencingToken: packet.fencingToken,
      provenance,
      unitResults: [],
      dimensionResults: [],
      candidates: [],
      evidence: []
    })

    expect(() => validateAnalysisResponse(packet, response)).toThrow("binding mismatch")
  })

  it("requires a terminal verifier disposition for every Jira criterion", () => {
    const verificationPacket = createVerificationPacket({
      schemaVersion: 1,
      kind: "verification_packet",
      runId: "run-1",
      reviewRevision: 1,
      harness: "copilot",
      scopeDigest: digest,
      attemptEpoch: 1,
      fencingToken: "00000000-0000-4000-8000-000000000002",
      analysisResponseDigest: digest,
      analysisInvocationId: "analysis-1",
      coverage: { total: 1, inspected: 1, excluded: 0, unsupported: 0, dimensions: 1 },
      jiraIssueKeys: ["PROJ-1"],
      candidates: [],
      evidence: [],
      jiraCriteria: [
        {
          issueKey: "PROJ-1",
          criterionId: "criterion-1",
          criterionDigest: digest,
          normalizedText: "The operation is idempotent",
          adfJsonPointer: "/fields/description/content/0"
        }
      ]
    })
    const response = createVerificationResponse({
      schemaVersion: 1,
      kind: "verification_response",
      runId: "run-1",
      reviewRevision: 1,
      packetDigest: verificationPacket.packetDigest,
      attemptEpoch: verificationPacket.attemptEpoch,
      fencingToken: verificationPacket.fencingToken,
      provenance: {
        ...provenance,
        agentRole: "ev-finding-verifier",
        invocationId: "verification-1"
      },
      candidateDispositions: [],
      jiraCriterionDispositions: []
    })

    expect(() => validateVerificationResponse(verificationPacket, response)).toThrow(
      "Jira criterion verification completeness mismatch"
    )
  })
})
