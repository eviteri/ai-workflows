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
    trustSource: z.literal("interactive_credential_broker"),
    provenanceArtifactId: z.string().min(1).max(512)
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
    provenanceArtifactId: artifact.provenanceArtifactId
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
      .optional()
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
    actions: z.array(executionActionSchema).min(1)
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
  approval: InteractiveApproval
  identity: PublicationIdentity
  markerKey: Uint8Array
  attemptEpoch?: number
}): PublicationExecutionPacket => {
  if (input.markerKey.byteLength < 32) {
    throw new Error("Publication marker key must contain at least 32 bytes")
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
    new Date(response.lease.acquiredAt) > new Date(response.lease.heldThrough) ||
    new Date(response.lease.heldThrough) > new Date(response.lease.expiresAt) ||
    new Date(response.lease.heldThrough) < new Date(response.provenance.capturedAt)
  ) {
    throw new Error("Publication lease attestation mismatch")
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
