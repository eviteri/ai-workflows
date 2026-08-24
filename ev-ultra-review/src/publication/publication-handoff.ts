import { randomUUID } from "node:crypto"
import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import { decideJiraTitle } from "../normalization/jira.js"
import type {
  InteractiveApproval,
  PublicationAction,
  PublicationIdentity,
  PublicationIntent
} from "./publication-gate.js"
import { signMarker } from "./publication-gate.js"

const digestSchema = z.string().length(64)
const harnessSchema = z.enum(["copilot", "opencode"])
const fencingTokenSchema = z.uuid()

const provenanceSchema = z
  .object({
    harness: harnessSchema,
    capabilityName: z.string().min(1).max(128),
    invocationId: z.string().min(1).max(256),
    capturedAt: z.iso.datetime()
  })
  .strict()

const identityBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("publication_identity"),
    provenance: provenanceSchema,
    expectedActorUuid: z.string().min(1).max(256),
    markerKeyId: z.string().min(1).max(128),
    bitbucketCredentialHandleId: z.string().min(1).max(256),
    markerKeyHandleId: z.string().min(1).max(256),
    trustSource: z.enum(["interactive_credential_broker", "automation_policy_broker"]),
    provenanceArtifactId: z.string().min(1).max(512),
    trustPolicyDigest: digestSchema,
    trustArtifactId: z.string().min(1).max(512),
    approvalAuthorityId: z.string().min(1).max(512)
  })
  .strict()

export const publicationIdentityArtifactSchema = identityBaseSchema
  .extend({ identityDigest: digestSchema })
  .strict()

export type PublicationIdentityArtifact = z.infer<typeof publicationIdentityArtifactSchema>

export const createPublicationIdentityArtifact = (
  value: z.input<typeof identityBaseSchema>
): PublicationIdentityArtifact => {
  const parsed = identityBaseSchema.parse(value)

  return publicationIdentityArtifactSchema.parse({
    ...parsed,
    identityDigest: canonicalDigest.json("ev.publication-identity-artifact.v1", parsed)
  })
}

export const parsePublicationIdentityArtifact = (value: unknown): PublicationIdentityArtifact => {
  const artifact = publicationIdentityArtifactSchema.parse(value)
  const { identityDigest, ...base } = artifact

  if (identityDigest !== canonicalDigest.json("ev.publication-identity-artifact.v1", base)) {
    throw new Error("Publication identity artifact digest mismatch")
  }

  return artifact
}

export const publicationIdentityFromArtifact = (
  artifact: PublicationIdentityArtifact
): PublicationIdentity => {
  const base = {
    expectedActorUuid: artifact.expectedActorUuid,
    markerKeyId: artifact.markerKeyId,
    bitbucketCredentialHandleId: artifact.bitbucketCredentialHandleId,
    markerKeyHandleId: artifact.markerKeyHandleId,
    trustSource: artifact.trustSource,
    provenanceArtifactId: artifact.provenanceArtifactId,
    trustPolicyDigest: artifact.trustPolicyDigest,
    trustArtifactId: artifact.trustArtifactId,
    approvalAuthorityId: artifact.approvalAuthorityId
  }

  return {
    ...base,
    identityDigest: canonicalDigest.json("ev.publication-identity.v1", base)
  }
}

const executionActionSchema = z
  .object({
    publicationKey: digestSchema,
    payloadDigest: digestSchema,
    kind: z.enum(["inline_create", "top_level_clean_create", "reply_create"]),
    body: z.string().min(1).max(100_000),
    markerMac: z.string().min(32).max(256),
    transmittedBody: z.string().min(1).max(110_000),
    coordinate: z
      .object({
        path: z.string().min(1),
        to: z.number().int().positive()
      })
      .strict()
      .optional(),
    parentCommentId: z.string().min(1).max(256).optional(),
    supersedesPublicationKey: digestSchema.optional(),
    correctionKind: z.enum(["withdrawn", "corrected"]).optional()
  })
  .strict()

const executionPacketBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("publication_execution_packet"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    harness: harnessSchema,
    attemptEpoch: z.number().int().positive().max(3),
    fencingToken: fencingTokenSchema,
    mode: z.enum(["create_or_adopt", "recovery_scan_only"]),
    intentDigest: digestSchema,
    approvalDigest: digestSchema,
    publicationIdentityDigest: digestSchema,
    destination: z
      .object({
        workspace: z.string().min(1),
        repository: z.string().min(1),
        pullRequestId: z.number().int().positive()
      })
      .strict(),
    headSha: z.string().regex(/^[a-f0-9]{7,64}$/u),
    titleDigest: digestSchema,
    actions: z.array(executionActionSchema).min(1),
    leaseBinding: z
      .object({
        preflightPacketDigest: digestSchema,
        preflightResponseDigest: digestSchema,
        leaseAttestationDigest: digestSchema,
        actionIndex: z.number().int().nonnegative()
      })
      .strict()
      .optional()
  })
  .strict()

export const publicationExecutionPacketSchema = executionPacketBaseSchema
  .extend({ packetDigest: digestSchema })
  .strict()

export type PublicationExecutionPacket = z.infer<typeof publicationExecutionPacketSchema>

const markerText = (
  action: PublicationAction,
  identity: PublicationIdentity,
  markerMac: string
): string =>
  `<!-- ev-ultra-review:${Buffer.from(
    JSON.stringify({
      version: 1,
      publicationKey: action.publicationKey,
      payloadDigest: action.payloadDigest,
      expectedActorUuid: identity.expectedActorUuid,
      markerKeyId: identity.markerKeyId,
      mac: markerMac
    })
  ).toString("base64url")} -->`

export const createPublicationExecutionPacket = (input: {
  runId: string
  reviewRevision: number
  harness: "copilot" | "opencode"
  mode?: "create_or_adopt" | "recovery_scan_only"
  intent: PublicationIntent
  approval: Pick<InteractiveApproval, "approvalDigest">
  identity: PublicationIdentity
  markerKey: Uint8Array
  attemptEpoch?: number
}): PublicationExecutionPacket => {
  if (input.markerKey.byteLength < 32) {
    throw new Error("Publication marker key must contain at least 32 bytes")
  }

  if (
    input.intent.actions.some(
      (action) =>
        action.kind === "reply_create" &&
        (!action.parentCommentId || !action.supersedesPublicationKey || !action.correctionKind)
    )
  ) {
    throw new Error("Correction reply action is missing its parent or supersession provenance")
  }

  const actions = input.intent.actions.map((action) => {
    const markerMac = signMarker(input.intent, action, input.identity, input.markerKey)
    const transmittedBody = `${action.body}\n\n${markerText(action, input.identity, markerMac)}`

    return {
      publicationKey: action.publicationKey,
      payloadDigest: action.payloadDigest,
      kind: action.kind,
      body: action.body,
      markerMac,
      transmittedBody,
      ...(action.kind === "inline_create"
        ? { coordinate: { path: action.path as string, to: action.line as number } }
        : {}),
      ...(action.kind === "reply_create"
        ? {
            parentCommentId: action.parentCommentId as string,
            supersedesPublicationKey: action.supersedesPublicationKey as string,
            correctionKind: action.correctionKind as "withdrawn" | "corrected"
          }
        : {})
    }
  })
  const base = executionPacketBaseSchema.parse({
    schemaVersion: 1,
    kind: "publication_execution_packet",
    runId: input.runId,
    reviewRevision: input.reviewRevision,
    harness: input.harness,
    attemptEpoch: input.attemptEpoch ?? 1,
    fencingToken: randomUUID(),
    mode: input.mode ?? "create_or_adopt",
    intentDigest: input.intent.intentDigest,
    approvalDigest: input.approval.approvalDigest,
    publicationIdentityDigest: input.identity.identityDigest,
    destination: input.intent.destination,
    headSha: input.intent.headSha,
    titleDigest: input.intent.titleDigest,
    actions
  })

  return publicationExecutionPacketSchema.parse({
    ...base,
    packetDigest: canonicalDigest.json("ev.publication-execution-packet.v1", base)
  })
}

const actionResultSchema = z
  .object({
    publicationKey: digestSchema,
    state: z.enum(["posted", "adopted", "unknown", "blocked"]),
    remoteComment: z
      .object({
        id: z.string().min(1).max(256),
        actorUuid: z.string().min(1).max(256),
        body: z.string().min(1).max(110_000)
      })
      .strict()
      .optional(),
    reason: z.string().min(1).max(2_000).optional()
  })
  .strict()

const executionResponseBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("publication_execution_response"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    packetDigest: digestSchema,
    attemptEpoch: z.number().int().positive().max(3),
    fencingToken: fencingTokenSchema,
    provenance: provenanceSchema,
    lease: z
      .object({
        key: z.string().min(1),
        ownerId: z.string().min(1),
        fencingToken: z.string().min(1),
        acquiredAt: z.iso.datetime(),
        expiresAt: z.iso.datetime(),
        heldThrough: z.iso.datetime(),
        providerAttestationArtifactId: z.string().min(1)
      })
      .strict(),
    freshState: z
      .object({
        headSha: z.string().regex(/^[a-f0-9]{7,64}$/u),
        title: z.string(),
        titleDigest: digestSchema,
        comments: z.literal("complete")
      })
      .strict(),
    actionResults: z.array(actionResultSchema).min(1)
  })
  .strict()

export const publicationExecutionResponseSchema = executionResponseBaseSchema
  .extend({ responseDigest: digestSchema })
  .strict()

export type PublicationExecutionResponse = z.infer<typeof publicationExecutionResponseSchema>

export const createPublicationExecutionResponse = (
  value: z.input<typeof executionResponseBaseSchema>
): PublicationExecutionResponse => {
  const parsed = executionResponseBaseSchema.parse(value)

  return publicationExecutionResponseSchema.parse({
    ...parsed,
    responseDigest: canonicalDigest.json("ev.publication-execution-response.v1", parsed)
  })
}

export const validatePublicationExecutionResponse = (
  packet: PublicationExecutionPacket,
  value: unknown,
  expectedActorUuid: string
): PublicationExecutionResponse => {
  const response = publicationExecutionResponseSchema.parse(value)
  const { responseDigest, ...base } = response

  if (responseDigest !== canonicalDigest.json("ev.publication-execution-response.v1", base)) {
    throw new Error("Publication execution response digest mismatch")
  }

  if (
    response.runId !== packet.runId ||
    response.reviewRevision !== packet.reviewRevision ||
    response.packetDigest !== packet.packetDigest ||
    response.attemptEpoch !== packet.attemptEpoch ||
    response.fencingToken !== packet.fencingToken ||
    response.provenance.harness !== packet.harness
  ) {
    throw new Error("Publication execution response binding mismatch")
  }

  if (
    response.freshState.headSha !== packet.headSha ||
    response.freshState.titleDigest !== packet.titleDigest ||
    decideJiraTitle(response.freshState.title).titleDigest !== packet.titleDigest
  ) {
    throw new Error("Publication execution response reports stale PR state")
  }

  const expectedLeaseKey = `${packet.destination.workspace}/${packet.destination.repository}#${packet.destination.pullRequestId}@${packet.headSha}`

  if (
    response.lease.key !== expectedLeaseKey ||
    (packet.leaseBinding && response.lease.fencingToken !== packet.fencingToken) ||
    new Date(response.lease.acquiredAt) > new Date(response.lease.heldThrough) ||
    new Date(response.lease.heldThrough) > new Date(response.lease.expiresAt) ||
    new Date(response.lease.heldThrough) < new Date(response.provenance.capturedAt)
  ) {
    throw new Error("Publication lease attestation mismatch")
  }

  if (!packet.leaseBinding) {
    throw new Error("Publication execution packet is not bound to a recorded preflight lease")
  }

  if (packet.leaseBinding.leaseAttestationDigest !== leaseBindingDigest(response.lease)) {
    throw new Error("Publication execution response substituted the preflight lease")
  }

  const expectedKeys = packet.actions.map((action) => action.publicationKey)
  const actualKeys = response.actionResults.map((result) => result.publicationKey)

  if (
    new Set(actualKeys).size !== actualKeys.length ||
    JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)
  ) {
    throw new Error("Publication action result completeness or order mismatch")
  }

  for (const result of response.actionResults) {
    const action = packet.actions.find((item) => item.publicationKey === result.publicationKey)

    if (!action) {
      throw new Error("Publication result references an unknown action")
    }

    if (result.state === "posted" || result.state === "adopted") {
      if (
        !result.remoteComment ||
        result.remoteComment.actorUuid !== expectedActorUuid ||
        result.remoteComment.body !== action.transmittedBody
      ) {
        throw new Error("Publication result remote actor or body mismatch")
      }
    } else if (!result.reason || result.remoteComment) {
      throw new Error("Unknown or blocked publication result requires only a reason")
    }

    if (packet.mode === "recovery_scan_only" && result.state === "posted") {
      throw new Error("Recovery scan cannot report a newly posted comment")
    }
  }

  return response
}

export const renewPublicationExecutionPacket = (
  packet: PublicationExecutionPacket
): PublicationExecutionPacket => {
  const { packetDigest: _packetDigest, ...base } = packet
  const attemptEpoch = base.attemptEpoch + 1

  if (attemptEpoch > 3) {
    throw new Error("Publication recovery epoch ceiling exhausted")
  }

  const renewed = executionPacketBaseSchema.parse({
    ...base,
    attemptEpoch,
    fencingToken: randomUUID(),
    mode: "recovery_scan_only"
  })

  return publicationExecutionPacketSchema.parse({
    ...renewed,
    packetDigest: canonicalDigest.json("ev.publication-execution-packet.v1", renewed)
  })
}

const preflightPacketBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("publication_preflight_packet"),
    permission: z.literal("read_only"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    harness: harnessSchema,
    attemptEpoch: z.number().int().positive().max(12),
    fencingToken: fencingTokenSchema,
    mode: z.enum(["create_or_adopt", "recovery_scan_only"]),
    intentDigest: digestSchema,
    approvalDigest: digestSchema,
    publicationIdentityDigest: digestSchema,
    destination: z
      .object({
        workspace: z.string().min(1),
        repository: z.string().min(1),
        pullRequestId: z.number().int().positive()
      })
      .strict(),
    headSha: z.string().regex(/^[a-f0-9]{7,64}$/u),
    titleDigest: digestSchema,
    completedPublicationKeys: z.array(digestSchema),
    actions: z.array(executionActionSchema).min(1)
  })
  .strict()

export const publicationPreflightPacketSchema = preflightPacketBaseSchema
  .extend({ packetDigest: digestSchema })
  .strict()

export type PublicationPreflightPacket = z.infer<typeof publicationPreflightPacketSchema>

export const createPublicationPreflightPacket = (input: {
  execution: PublicationExecutionPacket
  completedPublicationKeys?: string[]
  mode?: "create_or_adopt" | "recovery_scan_only"
  attemptEpoch?: number
}): PublicationPreflightPacket => {
  const completedPublicationKeys = [...new Set(input.completedPublicationKeys ?? [])]

  if (
    completedPublicationKeys.some(
      (key) => !input.execution.actions.some((action) => action.publicationKey === key)
    )
  ) {
    throw new Error("Publication preflight completion set contains an unknown action")
  }

  const base = preflightPacketBaseSchema.parse({
    schemaVersion: 1,
    kind: "publication_preflight_packet",
    permission: "read_only",
    runId: input.execution.runId,
    reviewRevision: input.execution.reviewRevision,
    harness: input.execution.harness,
    attemptEpoch: input.attemptEpoch ?? input.execution.attemptEpoch,
    fencingToken: randomUUID(),
    mode: input.mode ?? "create_or_adopt",
    intentDigest: input.execution.intentDigest,
    approvalDigest: input.execution.approvalDigest,
    publicationIdentityDigest: input.execution.publicationIdentityDigest,
    destination: input.execution.destination,
    headSha: input.execution.headSha,
    titleDigest: input.execution.titleDigest,
    completedPublicationKeys,
    actions: input.execution.actions
  })

  return publicationPreflightPacketSchema.parse({
    ...base,
    packetDigest: canonicalDigest.json("ev.publication-preflight-packet.v1", base)
  })
}

const preflightObservationSchema = z
  .object({
    publicationKey: digestSchema,
    state: z.enum(["absent", "adopted", "ambiguous"]),
    remoteComment: z
      .object({
        id: z.string().min(1).max(256),
        actorUuid: z.string().min(1).max(256),
        body: z.string().min(1).max(110_000)
      })
      .strict()
      .optional(),
    authenticatedMarker: z
      .object({
        publicationKey: digestSchema,
        payloadDigest: digestSchema,
        markerKeyId: z.string().min(1).max(128),
        verificationArtifactId: z.string().min(1).max(512)
      })
      .strict()
      .optional(),
    reason: z.string().min(1).max(2_000).optional()
  })
  .strict()

const preflightResponseBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("publication_preflight_response"),
    runId: z.string().min(1),
    reviewRevision: z.number().int().positive(),
    packetDigest: digestSchema,
    attemptEpoch: z.number().int().positive().max(12),
    fencingToken: fencingTokenSchema,
    provenance: provenanceSchema,
    lease: executionResponseBaseSchema.shape.lease,
    freshState: executionResponseBaseSchema.shape.freshState,
    actionObservations: z.array(preflightObservationSchema).min(1)
  })
  .strict()

export const publicationPreflightResponseSchema = preflightResponseBaseSchema
  .extend({ responseDigest: digestSchema })
  .strict()

export type PublicationPreflightResponse = z.infer<typeof publicationPreflightResponseSchema>

const leaseBindingDigest = (
  lease: z.infer<typeof executionResponseBaseSchema.shape.lease>
): string =>
  canonicalDigest.json("ev.publication-lease-binding.v1", {
    key: lease.key,
    ownerId: lease.ownerId,
    fencingToken: lease.fencingToken,
    acquiredAt: lease.acquiredAt,
    expiresAt: lease.expiresAt,
    providerAttestationArtifactId: lease.providerAttestationArtifactId
  })

export const createPublicationPreflightResponse = (
  value: z.input<typeof preflightResponseBaseSchema>
): PublicationPreflightResponse => {
  const parsed = preflightResponseBaseSchema.parse(value)

  return publicationPreflightResponseSchema.parse({
    ...parsed,
    responseDigest: canonicalDigest.json("ev.publication-preflight-response.v1", parsed)
  })
}

const assertFreshStateAndLease = (
  packet: Pick<
    PublicationPreflightPacket,
    "destination" | "headSha" | "titleDigest" | "fencingToken"
  >,
  response: Pick<PublicationPreflightResponse, "freshState" | "lease" | "provenance">
): void => {
  if (
    response.freshState.headSha !== packet.headSha ||
    response.freshState.titleDigest !== packet.titleDigest ||
    decideJiraTitle(response.freshState.title).titleDigest !== packet.titleDigest
  ) {
    throw new Error("Publication preflight reports stale PR state")
  }

  const expectedLeaseKey = `${packet.destination.workspace}/${packet.destination.repository}#${packet.destination.pullRequestId}@${packet.headSha}`

  if (
    response.lease.key !== expectedLeaseKey ||
    response.lease.fencingToken !== packet.fencingToken ||
    new Date(response.lease.acquiredAt) > new Date(response.provenance.capturedAt) ||
    new Date(response.provenance.capturedAt) > new Date(response.lease.expiresAt) ||
    new Date(response.lease.heldThrough) < new Date(response.provenance.capturedAt) ||
    new Date(response.lease.heldThrough) > new Date(response.lease.expiresAt)
  ) {
    throw new Error("Publication preflight lease attestation mismatch")
  }
}

export const validatePublicationPreflightResponse = (
  packet: PublicationPreflightPacket,
  value: unknown,
  expectedActorUuid: string,
  markerTrust: { acceptedMarkerKeyIds: string[]; retiredMarkerKeyIds: string[] } = {
    acceptedMarkerKeyIds: [],
    retiredMarkerKeyIds: []
  }
): PublicationPreflightResponse => {
  const response = publicationPreflightResponseSchema.parse(value)
  const { responseDigest, ...base } = response

  if (responseDigest !== canonicalDigest.json("ev.publication-preflight-response.v1", base)) {
    throw new Error("Publication preflight response digest mismatch")
  }

  if (
    response.runId !== packet.runId ||
    response.reviewRevision !== packet.reviewRevision ||
    response.packetDigest !== packet.packetDigest ||
    response.attemptEpoch !== packet.attemptEpoch ||
    response.fencingToken !== packet.fencingToken ||
    response.provenance.harness !== packet.harness
  ) {
    throw new Error("Publication preflight response binding mismatch")
  }

  assertFreshStateAndLease(packet, response)
  const expectedKeys = packet.actions.map((action) => action.publicationKey)
  const actualKeys = response.actionObservations.map((item) => item.publicationKey)

  if (
    new Set(actualKeys).size !== actualKeys.length ||
    JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)
  ) {
    throw new Error("Publication preflight observation completeness or order mismatch")
  }

  for (const observation of response.actionObservations) {
    const action = packet.actions.find(
      (candidate) => candidate.publicationKey === observation.publicationKey
    ) as (typeof packet.actions)[number]

    if (observation.state === "adopted") {
      const authenticatedMarker = observation.authenticatedMarker
      const exactCurrentBody = observation.remoteComment?.body === action.transmittedBody
      const acceptedRotatedMarker = Boolean(
        authenticatedMarker &&
        markerTrust.acceptedMarkerKeyIds.includes(authenticatedMarker.markerKeyId) &&
        !markerTrust.retiredMarkerKeyIds.includes(authenticatedMarker.markerKeyId) &&
        authenticatedMarker.publicationKey === action.publicationKey &&
        authenticatedMarker.payloadDigest === action.payloadDigest &&
        observation.remoteComment?.body.startsWith(action.body)
      )

      if (
        !observation.remoteComment ||
        observation.remoteComment.actorUuid !== expectedActorUuid ||
        (!exactCurrentBody && !acceptedRotatedMarker) ||
        observation.reason
      ) {
        throw new Error("Publication preflight adopted comment actor or body mismatch")
      }
    } else if (
      observation.remoteComment ||
      observation.authenticatedMarker ||
      (observation.state === "ambiguous" && !observation.reason)
    ) {
      throw new Error("Publication preflight observation evidence mismatch")
    }

    if (
      packet.completedPublicationKeys.includes(observation.publicationKey) &&
      observation.state !== "adopted"
    ) {
      throw new Error("Previously completed publication action disappeared from the complete scan")
    }
  }

  return response
}

export const createLeaseBoundExecutionPacket = (
  preflight: PublicationPreflightPacket,
  response: PublicationPreflightResponse
): PublicationExecutionPacket => {
  const unresolved = response.actionObservations.find(
    (observation) =>
      observation.state === "absent" &&
      !preflight.completedPublicationKeys.includes(observation.publicationKey)
  )

  if (preflight.mode === "recovery_scan_only" || !unresolved) {
    throw new Error("Read-only publication preflight does not authorize a write action")
  }

  const actionIndex = preflight.actions.findIndex(
    (action) => action.publicationKey === unresolved.publicationKey
  )
  const leaseAttestationDigest = leaseBindingDigest(response.lease)
  const base = executionPacketBaseSchema.parse({
    schemaVersion: 1,
    kind: "publication_execution_packet",
    runId: preflight.runId,
    reviewRevision: preflight.reviewRevision,
    harness: preflight.harness,
    attemptEpoch: preflight.attemptEpoch,
    fencingToken: preflight.fencingToken,
    mode: "create_or_adopt",
    intentDigest: preflight.intentDigest,
    approvalDigest: preflight.approvalDigest,
    publicationIdentityDigest: preflight.publicationIdentityDigest,
    destination: preflight.destination,
    headSha: preflight.headSha,
    titleDigest: preflight.titleDigest,
    actions: [preflight.actions[actionIndex]],
    leaseBinding: {
      preflightPacketDigest: preflight.packetDigest,
      preflightResponseDigest: response.responseDigest,
      leaseAttestationDigest,
      actionIndex
    }
  })

  return publicationExecutionPacketSchema.parse({
    ...base,
    packetDigest: canonicalDigest.json("ev.publication-execution-packet.v1", base)
  })
}

export const renewPublicationPreflightPacket = (
  packet: PublicationPreflightPacket,
  completedPublicationKeys: string[],
  mode: "create_or_adopt" | "recovery_scan_only"
): PublicationPreflightPacket => {
  const attemptEpoch = packet.attemptEpoch + 1

  if (attemptEpoch > 12) {
    throw new Error("Publication preflight epoch ceiling exhausted")
  }

  const { packetDigest: _packetDigest, ...source } = packet
  const base = preflightPacketBaseSchema.parse({
    ...source,
    attemptEpoch,
    fencingToken: randomUUID(),
    mode,
    completedPublicationKeys: [...new Set(completedPublicationKeys)]
  })

  return publicationPreflightPacketSchema.parse({
    ...base,
    packetDigest: canonicalDigest.json("ev.publication-preflight-packet.v1", base)
  })
}
