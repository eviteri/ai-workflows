import { randomUUID } from "node:crypto"
import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import { validateOutput } from "../security/redaction.js"

export const requiredHostCapabilitySchema = z.enum([
  "scm.bitbucket.pr.read",
  "tracker.jira.issue.read",
  "scm.bitbucket.pr.comment.write",
  "publication.identity.broker",
  "publication.lease.shared"
])

export type RequiredHostCapability = z.infer<typeof requiredHostCapabilitySchema>

export const REQUIRED_HOST_CAPABILITIES: readonly RequiredHostCapability[] = [
  "scm.bitbucket.pr.read",
  "tracker.jira.issue.read",
  "scm.bitbucket.pr.comment.write",
  "publication.identity.broker",
  "publication.lease.shared"
]

const requestBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("host_qualification_request"),
    harness: z.enum(["copilot", "opencode"]),
    nonce: z.uuid(),
    requestedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    requiredCapabilities: z.array(requiredHostCapabilitySchema).length(5)
  })
  .strict()

export const hostQualificationRequestSchema = requestBaseSchema
  .extend({ requestDigest: z.string().length(64) })
  .strict()

export type HostQualificationRequest = z.infer<typeof hostQualificationRequestSchema>

const capabilityProbeSchema = z
  .object({
    capabilityId: requiredHostCapabilitySchema,
    capabilityName: z.string().min(1).max(256),
    invocationId: z.string().min(1).max(256),
    probeMode: z.enum(["synthetic_contract", "non_production_live"]),
    status: z.literal("passed"),
    credentialBoundary: z.literal("host_owned"),
    artifactId: z.string().min(1).max(512),
    evidenceDigest: z.string().length(64),
    nonProductionTarget: z.string().min(1).max(256).optional()
  })
  .strict()
  .superRefine((probe, context) => {
    if ((probe.probeMode === "non_production_live") !== Boolean(probe.nonProductionTarget)) {
      context.addIssue({
        code: "custom",
        message: "Live qualification probes require a named non-production target"
      })
    }
  })

const leaseConformanceSchema = z
  .object({
    providerId: z.string().min(1).max(256),
    checks: z.tuple([
      z.literal("ownership"),
      z.literal("mutual_exclusion"),
      z.literal("renewal"),
      z.literal("release"),
      z.literal("stale_fence_rejection")
    ]),
    firstFencingTokenDigest: z.string().length(64),
    secondFencingTokenDigest: z.string().length(64),
    evidenceArtifactId: z.string().min(1).max(512)
  })
  .strict()
  .superRefine((lease, context) => {
    if (lease.firstFencingTokenDigest === lease.secondFencingTokenDigest) {
      context.addIssue({ code: "custom", message: "Lease fencing evidence did not advance" })
    }
  })

export const hostQualificationResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("host_qualification_response"),
    requestDigest: z.string().length(64),
    harness: z.enum(["copilot", "opencode"]),
    capturedAt: z.iso.datetime(),
    coordinatorCapabilityName: z.string().min(1).max(256),
    coordinatorInvocationId: z.string().min(1).max(256),
    capabilities: z.array(capabilityProbeSchema).length(5),
    leaseConformance: leaseConformanceSchema
  })
  .strict()

export type HostQualificationResponse = z.infer<typeof hostQualificationResponseSchema>

const capabilityBindingSchema = z
  .object({
    capabilityId: requiredHostCapabilitySchema,
    capabilityName: z.string().min(1).max(256),
    probeMode: z.enum(["synthetic_contract", "non_production_live"]),
    evidenceDigest: z.string().length(64)
  })
  .strict()

const reportBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("host_qualification_report"),
    harness: z.enum(["copilot", "opencode"]),
    status: z.enum(["contract_ready", "non_production_live_qualified"]),
    liveProductionQualification: z.literal("not_claimed"),
    requestDigest: z.string().length(64),
    responseDigest: z.string().length(64),
    capabilityBindings: z.array(capabilityBindingSchema).length(5),
    leaseProviderId: z.string().min(1).max(256),
    qualifiedAt: z.iso.datetime(),
    requalifyAfter: z.iso.datetime()
  })
  .strict()

export const hostQualificationReportSchema = reportBaseSchema
  .extend({ qualificationDigest: z.string().length(64) })
  .strict()

export type HostQualificationReport = z.infer<typeof hostQualificationReportSchema>

export const parseHostQualificationReport = (value: unknown): HostQualificationReport => {
  const report = hostQualificationReportSchema.parse(value)
  const { qualificationDigest: _qualificationDigest, ...base } = report
  const capabilityIds = report.capabilityBindings.map((binding) => binding.capabilityId)
  const live = report.capabilityBindings.every(
    (binding) => binding.probeMode === "non_production_live"
  )
  const expectedRequalification = new Date(
    new Date(report.qualifiedAt).getTime() + 30 * 24 * 60 * 60_000
  ).toISOString()

  if (
    canonicalDigest.json("ev.host-qualification-report.v1", base) !== report.qualificationDigest ||
    new Set(capabilityIds).size !== REQUIRED_HOST_CAPABILITIES.length ||
    REQUIRED_HOST_CAPABILITIES.some((capabilityId) => !capabilityIds.includes(capabilityId)) ||
    live !== (report.status === "non_production_live_qualified") ||
    report.requalifyAfter !== expectedRequalification ||
    validateOutput(JSON.stringify(report)).length > 0
  ) {
    throw new Error("Host qualification report digest is invalid")
  }

  return report
}

export const createHostQualificationRequest = (
  harness: "copilot" | "opencode",
  now = new Date()
): HostQualificationRequest => {
  const base = {
    schemaVersion: 1 as const,
    kind: "host_qualification_request" as const,
    harness,
    nonce: randomUUID(),
    requestedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 30 * 60_000).toISOString(),
    requiredCapabilities: [...REQUIRED_HOST_CAPABILITIES]
  }

  return hostQualificationRequestSchema.parse({
    ...base,
    requestDigest: canonicalDigest.json("ev.host-qualification-request.v1", base)
  })
}

export const validateHostQualificationResponse = (
  requestValue: unknown,
  responseValue: unknown,
  now = new Date()
): HostQualificationReport => {
  const request = hostQualificationRequestSchema.parse(requestValue)
  const { requestDigest: _requestDigest, ...requestBase } = request

  if (
    canonicalDigest.json("ev.host-qualification-request.v1", requestBase) !== request.requestDigest
  ) {
    throw new Error("Host qualification request digest is invalid")
  }

  if (new Date(request.expiresAt) <= now) {
    throw new Error("Host qualification request expired")
  }

  const response = hostQualificationResponseSchema.parse(responseValue)

  if (response.requestDigest !== request.requestDigest || response.harness !== request.harness) {
    throw new Error("Host qualification response does not match its request")
  }

  const capturedAt = new Date(response.capturedAt)

  if (
    capturedAt < new Date(request.requestedAt) ||
    capturedAt > new Date(request.expiresAt) ||
    capturedAt.getTime() > now.getTime() + 5 * 60_000
  ) {
    throw new Error("Host qualification response timestamp is outside the request window")
  }

  const observed = response.capabilities.map((probe) => probe.capabilityId)

  if (
    new Set(observed).size !== REQUIRED_HOST_CAPABILITIES.length ||
    REQUIRED_HOST_CAPABILITIES.some((capabilityId) => !observed.includes(capabilityId))
  ) {
    throw new Error("Host qualification response is missing or duplicates a required capability")
  }

  const serialized = JSON.stringify(response)
  const unsafe = validateOutput(serialized)

  if (unsafe.length) {
    throw new Error(`Host qualification response contains unsafe output: ${unsafe.join(",")}`)
  }

  const responseDigest = canonicalDigest.json("ev.host-qualification-response.v1", response)
  const live = response.capabilities.every((probe) => probe.probeMode === "non_production_live")
  const qualifiedAt = response.capturedAt
  const reportBase = {
    schemaVersion: 1 as const,
    kind: "host_qualification_report" as const,
    harness: request.harness,
    status: live ? ("non_production_live_qualified" as const) : ("contract_ready" as const),
    liveProductionQualification: "not_claimed" as const,
    requestDigest: request.requestDigest,
    responseDigest,
    capabilityBindings: response.capabilities
      .map((probe) => ({
        capabilityId: probe.capabilityId,
        capabilityName: probe.capabilityName,
        probeMode: probe.probeMode,
        evidenceDigest: probe.evidenceDigest
      }))
      .sort((left, right) => left.capabilityId.localeCompare(right.capabilityId, "en")),
    leaseProviderId: response.leaseConformance.providerId,
    qualifiedAt,
    requalifyAfter: new Date(new Date(qualifiedAt).getTime() + 30 * 24 * 60 * 60_000).toISOString()
  }

  return parseHostQualificationReport({
    ...reportBase,
    qualificationDigest: canonicalDigest.json("ev.host-qualification-report.v1", reportBase)
  })
}
