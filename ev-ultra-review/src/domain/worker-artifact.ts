import { z } from "zod"
import { candidateFindingSchema, evidenceSchema } from "./artifacts.js"
import { canonicalDigest } from "../security/canonical-digest.js"

const digestSchema = z.string().length(64)
const MAX_WORKER_PACKET_BYTES = 25_000_000
const harnessSchema = z.enum(["copilot", "opencode"])
const fencingTokenSchema = z.uuid()
const provenanceSchema = z
  .object({
    harness: harnessSchema,
    agentRole: z.enum(["ev-risk-analyzer", "ev-finding-verifier"]),
    invocationId: z.string().min(1).max(256),
    capturedAt: z.iso.datetime()
  })
  .strict()

const coverageUnitSchema = z
  .object({
    unitId: z.string().min(1),
    path: z.string().min(1),
    disposition: z.enum(["inspect", "exclude", "unsupported"]),
    evidenceIds: z.array(z.string())
  })
  .strict()

const dimensionPlanItemSchema = z
  .object({
    planItemId: z.string().min(1),
    coverageUnitId: z.string().min(1),
    policyPackId: z.string().min(1),
    dimensionId: z.string().min(1),
    applicability: z.enum(["required", "not_applicable"]),
    evidenceIds: z.array(z.string())
  })
  .strict()

const jiraCriterionSchema = z
  .object({
    issueKey: z.string().min(1),
    criterionId: z.string().min(1),
    criterionDigest: digestSchema,
    normalizedText: z.string().min(1),
    adfJsonPointer: z.string().min(1)
  })
  .strict()

const analysisPacketBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("analysis_packet"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    harness: harnessSchema,
    scopeDigest: digestSchema,
    attemptEpoch: z.number().int().positive().max(3),
    fencingToken: fencingTokenSchema,
    committedThroughSequence: z.number().int().positive(),
    coveragePlanDigest: digestSchema,
    dimensionPlanDigest: digestSchema,
    context: z
      .object({
        diff: z.string(),
        files: z.array(
          z
            .object({
              path: z.string().min(1),
              digest: digestSchema,
              bytesBase64url: z.string()
            })
            .strict()
        )
      })
      .strict(),
    units: z.array(coverageUnitSchema),
    dimensionPlanItems: z.array(dimensionPlanItemSchema),
    jiraIssueKeys: z.array(z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/u)),
    jiraCriteria: z.array(jiraCriterionSchema)
  })
  .strict()

export const analysisPacketSchema = analysisPacketBaseSchema
  .extend({ packetDigest: digestSchema })
  .strict()

export type AnalysisPacket = z.infer<typeof analysisPacketSchema>

const analysisResponseBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("analysis_response"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    packetDigest: digestSchema,
    attemptEpoch: z.number().int().positive().max(3),
    fencingToken: fencingTokenSchema,
    provenance: provenanceSchema.extend({ agentRole: z.literal("ev-risk-analyzer") }).strict(),
    unitResults: z.array(
      z
        .object({
          unitId: z.string().min(1),
          candidateIds: z.array(z.string()),
          evidenceIds: z.array(z.string()),
          disposition: z.enum(["candidates_proposed", "no_finding", "not_applicable"]),
          reason: z.string().min(1)
        })
        .strict()
    ),
    dimensionResults: z.array(
      z
        .object({
          planItemId: z.string().min(1),
          status: z.enum(["checked", "blocked", "not_applicable"]),
          evidenceIds: z.array(z.string()),
          candidateIds: z.array(z.string()),
          reason: z.string().min(1)
        })
        .strict()
    ),
    candidates: z.array(candidateFindingSchema),
    evidence: z.array(evidenceSchema)
  })
  .strict()

export const analysisResponseSchema = analysisResponseBaseSchema
  .extend({ responseDigest: digestSchema })
  .strict()

export type AnalysisResponse = z.infer<typeof analysisResponseSchema>

const verificationPacketBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("verification_packet"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    harness: harnessSchema,
    scopeDigest: digestSchema,
    attemptEpoch: z.number().int().positive().max(3),
    fencingToken: fencingTokenSchema,
    analysisResponseDigest: digestSchema,
    analysisInvocationId: z.string().min(1).max(256),
    coverage: z
      .object({
        total: z.number().int().nonnegative(),
        inspected: z.number().int().nonnegative(),
        excluded: z.number().int().nonnegative(),
        unsupported: z.number().int().nonnegative(),
        dimensions: z.number().int().nonnegative()
      })
      .strict(),
    jiraIssueKeys: z.array(z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/u)),
    candidates: z.array(candidateFindingSchema),
    evidence: z.array(evidenceSchema),
    jiraCriteria: z.array(jiraCriterionSchema),
    challenge: z
      .object({
        challengeId: z.string().min(1),
        findingId: z.string().min(1),
        priorReviewRevision: z.number().int().positive(),
        priorReviewDigest: digestSchema,
        statement: z.string().min(1).max(10_000),
        statementDigest: digestSchema
      })
      .strict()
      .optional()
  })
  .strict()

export const verificationPacketSchema = verificationPacketBaseSchema
  .extend({ packetDigest: digestSchema })
  .strict()

export type VerificationPacket = z.infer<typeof verificationPacketSchema>

const verificationResponseBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("verification_response"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    packetDigest: digestSchema,
    attemptEpoch: z.number().int().positive().max(3),
    fencingToken: fencingTokenSchema,
    provenance: provenanceSchema.extend({ agentRole: z.literal("ev-finding-verifier") }).strict(),
    candidateDispositions: z.array(
      z
        .object({
          candidateId: z.string().min(1),
          state: z.enum(["verified", "dismissed", "needs_information"]),
          validationIds: z.array(z.string()),
          attemptedDisproof: z.string().min(1),
          confidence: z.enum(["high", "medium", "low"]),
          finalSeverity: z.enum(["critical", "major", "minor"]).optional(),
          remediationDirection: z.string().min(1),
          reason: z.string().min(1)
        })
        .strict()
    ),
    jiraCriterionDispositions: z.array(
      z
        .object({
          criterionId: z.string().min(1),
          status: z.enum(["verified", "not_verified", "blocked"]),
          evidenceIds: z.array(z.string()),
          reason: z.string().min(1)
        })
        .strict()
    )
  })
  .strict()

export const verificationResponseSchema = verificationResponseBaseSchema
  .extend({ responseDigest: digestSchema })
  .strict()

export type VerificationResponse = z.infer<typeof verificationResponseSchema>

const withDigest = <T extends Record<string, unknown>, F extends "packetDigest" | "responseDigest">(
  domain: string,
  value: T,
  field: F
): T & Record<F, string> =>
  ({
    ...value,
    [field]: canonicalDigest.json(domain, value)
  }) as T & Record<F, string>

const assertPacketSize = (value: unknown): void => {
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_WORKER_PACKET_BYTES) {
    throw new Error(`Worker packet exceeds ${MAX_WORKER_PACKET_BYTES} bytes`)
  }
}

export const createAnalysisPacket = (
  value: z.input<typeof analysisPacketBaseSchema>
): AnalysisPacket => {
  const parsed = analysisPacketBaseSchema.parse(value)

  if (parsed.jiraCriteria.some((criterion) => !parsed.jiraIssueKeys.includes(criterion.issueKey))) {
    throw new Error("Analysis packet Jira criterion is not bound to a required issue")
  }

  assertPacketSize(parsed)

  return analysisPacketSchema.parse(withDigest("ev.analysis-packet.v1", parsed, "packetDigest"))
}

export const createVerificationPacket = (
  value: z.input<typeof verificationPacketBaseSchema>
): VerificationPacket => {
  const parsed = verificationPacketBaseSchema.parse(value)

  if (parsed.jiraCriteria.some((criterion) => !parsed.jiraIssueKeys.includes(criterion.issueKey))) {
    throw new Error("Verification packet Jira criterion is not bound to a required issue")
  }

  if (
    parsed.challenge &&
    (parsed.challenge.statementDigest !==
      canonicalDigest.json("ev.challenge-statement.v1", parsed.challenge.statement) ||
      parsed.challenge.priorReviewRevision >= parsed.reviewRevision ||
      !parsed.candidates.some((candidate) => candidate.id === parsed.challenge?.findingId))
  ) {
    throw new Error("Verification packet challenge binding mismatch")
  }

  assertPacketSize(parsed)

  return verificationPacketSchema.parse(
    withDigest("ev.verification-packet.v1", parsed, "packetDigest")
  )
}

export const createAnalysisResponse = (value: unknown): AnalysisResponse => {
  const parsed = analysisResponseBaseSchema.parse(value)

  return analysisResponseSchema.parse(
    withDigest("ev.analysis-response.v1", parsed, "responseDigest")
  )
}

export const createVerificationResponse = (value: unknown): VerificationResponse => {
  const parsed = verificationResponseBaseSchema.parse(value)

  return verificationResponseSchema.parse(
    withDigest("ev.verification-response.v1", parsed, "responseDigest")
  )
}

const verifyDigest = <T extends { responseDigest: string }>(domain: string, value: T): void => {
  const { responseDigest, ...unsigned } = value

  if (responseDigest !== canonicalDigest.json(domain, unsigned)) {
    throw new Error("Worker response digest mismatch")
  }
}

export const parseAnalysisResponse = (value: unknown): AnalysisResponse => {
  const response = analysisResponseSchema.parse(value)

  verifyDigest("ev.analysis-response.v1", response)

  return response
}

export const parseVerificationResponse = (value: unknown): VerificationResponse => {
  const response = verificationResponseSchema.parse(value)

  verifyDigest("ev.verification-response.v1", response)

  return response
}

const exactIds = (label: string, expected: string[], actual: string[]): void => {
  if (
    new Set(actual).size !== actual.length ||
    [...expected].sort().join("\0") !== [...actual].sort().join("\0")
  ) {
    throw new Error(`${label} completeness mismatch`)
  }
}

export const validateAnalysisResponse = (
  packet: AnalysisPacket,
  value: unknown
): AnalysisResponse => {
  const response = parseAnalysisResponse(value)

  if (
    response.runId !== packet.runId ||
    response.reviewRevision !== packet.reviewRevision ||
    response.packetDigest !== packet.packetDigest ||
    response.attemptEpoch !== packet.attemptEpoch ||
    response.fencingToken !== packet.fencingToken ||
    response.provenance.harness !== packet.harness
  ) {
    throw new Error("Analysis response binding mismatch")
  }

  exactIds(
    "Coverage unit",
    packet.units.map((item) => item.unitId),
    response.unitResults.map((item) => item.unitId)
  )
  exactIds(
    "Dimension",
    packet.dimensionPlanItems.map((item) => item.planItemId),
    response.dimensionResults.map((item) => item.planItemId)
  )
  const candidateIds = response.candidates.map((item) => item.id)
  const evidenceIds = response.evidence.map((item) => item.id)

  if (new Set(candidateIds).size !== candidateIds.length) {
    throw new Error("Duplicate analysis candidate ID")
  }

  if (new Set(evidenceIds).size !== evidenceIds.length) {
    throw new Error("Duplicate analysis evidence ID")
  }

  const candidateSet = new Set(candidateIds)
  const evidenceSet = new Set(evidenceIds)
  const pathSet = new Set(packet.units.map((item) => item.path))
  const acceptedArtifactIds = new Set([
    packet.scopeDigest,
    ...packet.context.files.map((item) => item.digest),
    ...packet.units.flatMap((item) => item.evidenceIds)
  ])

  if (
    response.evidence.some(
      (item) =>
        !acceptedArtifactIds.has(item.artifactId) ||
        item.sourceSequence > packet.committedThroughSequence
    )
  ) {
    throw new Error("Analysis evidence is not bound to committed packet context")
  }

  for (const candidate of response.candidates) {
    if (
      !pathSet.has(candidate.location.path) ||
      !candidate.evidenceIds.every((id) => evidenceSet.has(id))
    ) {
      throw new Error("Analysis candidate is cross-wired to unknown path or evidence")
    }
  }

  for (const result of response.unitResults) {
    if (
      !result.candidateIds.every((id) => candidateSet.has(id)) ||
      !result.evidenceIds.every((id) => evidenceSet.has(id))
    ) {
      throw new Error("Coverage result references unknown candidates or evidence")
    }

    if ((result.disposition === "candidates_proposed") !== Boolean(result.candidateIds.length)) {
      throw new Error("Coverage result disposition does not match its candidate IDs")
    }

    const planned = packet.units.find((item) => item.unitId === result.unitId)

    if (planned?.disposition === "inspect" && result.evidenceIds.length === 0) {
      throw new Error("Inspected coverage unit requires evidence")
    }
  }

  for (const result of response.dimensionResults) {
    if (
      !result.candidateIds.every((id) => candidateSet.has(id)) ||
      !result.evidenceIds.every((id) => evidenceSet.has(id))
    ) {
      throw new Error("Dimension result references unknown evidence or candidates")
    }

    const planned = packet.dimensionPlanItems.find((item) => item.planItemId === result.planItemId)

    if (
      (planned?.applicability === "required" && result.status === "not_applicable") ||
      (planned?.applicability === "not_applicable" && result.status !== "not_applicable")
    ) {
      throw new Error("Dimension result contradicts compiled applicability")
    }

    if (result.status === "checked" && result.evidenceIds.length === 0) {
      throw new Error("Checked dimension requires evidence")
    }
  }

  return response
}

export const validateVerificationResponse = (
  packet: VerificationPacket,
  value: unknown
): VerificationResponse => {
  const response = parseVerificationResponse(value)

  if (
    response.runId !== packet.runId ||
    response.reviewRevision !== packet.reviewRevision ||
    response.packetDigest !== packet.packetDigest ||
    response.attemptEpoch !== packet.attemptEpoch ||
    response.fencingToken !== packet.fencingToken ||
    response.provenance.harness !== packet.harness ||
    response.provenance.invocationId === packet.analysisInvocationId
  ) {
    throw new Error("Verification response binding mismatch")
  }

  exactIds(
    "Candidate verification",
    packet.candidates.map((item) => item.id),
    response.candidateDispositions.map((item) => item.candidateId)
  )
  exactIds(
    "Jira criterion verification",
    packet.jiraCriteria.map((item) => item.criterionId),
    response.jiraCriterionDispositions.map((item) => item.criterionId)
  )
  const evidenceIds = new Set(packet.evidence.map((item) => item.id))
  const severityRank = { minor: 1, major: 2, critical: 3 } as const

  for (const disposition of response.candidateDispositions) {
    if (!disposition.validationIds.every((id) => evidenceIds.has(id))) {
      throw new Error("Verification disposition references unknown evidence")
    }

    if (disposition.state === "verified" && disposition.validationIds.length === 0) {
      throw new Error("Verified candidate requires validation evidence")
    }

    if (disposition.state === "verified" && disposition.confidence === "low") {
      throw new Error("Low-confidence candidate cannot be verified")
    }

    const candidate = packet.candidates.find((item) => item.id === disposition.candidateId)

    if (
      disposition.finalSeverity &&
      (disposition.state !== "verified" ||
        !candidate ||
        severityRank[disposition.finalSeverity] > severityRank[candidate.proposedSeverity])
    ) {
      throw new Error("Verification cannot upgrade severity or revise a dismissed candidate")
    }
  }

  if (
    packet.challenge &&
    !response.candidateDispositions.some((item) => item.candidateId === packet.challenge?.findingId)
  ) {
    throw new Error("Challenge response omitted the challenged finding")
  }

  for (const disposition of response.jiraCriterionDispositions) {
    if (!disposition.evidenceIds.every((id) => evidenceIds.has(id))) {
      throw new Error("Jira disposition references unknown evidence")
    }
  }

  return response
}
