import { describe, expect, it } from "vitest"
import { decideJiraTitle } from "../normalization/jira.js"
import type { ReviewResult } from "../review/renderer.js"
import { createInteractiveApproval, prepareIntent } from "./publication-gate.js"
import {
  createLeaseBoundExecutionPacket,
  createPublicationExecutionPacket,
  createPublicationExecutionResponse,
  createPublicationIdentityArtifact,
  createPublicationPreflightPacket,
  createPublicationPreflightResponse,
  publicationIdentityFromArtifact,
  renewPublicationPreflightPacket,
  validatePublicationExecutionResponse,
  validatePublicationPreflightResponse
} from "./publication-handoff.js"

const review: ReviewResult = {
  runId: "run",
  source: "Bitbucket PR w/repo#1",
  scopeDigest: "s".repeat(64),
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  intent: "No Jira context supplied",
  findings: [],
  checks: [],
  coverage: { total: 1, inspected: 1, excluded: 0, unsupported: 0, dimensions: 8 },
  limitations: [],
  reviewDigest: "d".repeat(64)
}

const identity = publicationIdentityFromArtifact(
  createPublicationIdentityArtifact({
    schemaVersion: 1,
    kind: "publication_identity",
    provenance: {
      harness: "copilot",
      capabilityName: "credential-broker",
      invocationId: "identity-1",
      capturedAt: "2026-08-24T12:00:00.000Z"
    },
    expectedActorUuid: "actor",
    markerKeyId: "key-1",
    bitbucketCredentialHandleId: "bitbucket-handle",
    markerKeyHandleId: "marker-handle",
    trustSource: "interactive_credential_broker",
    provenanceArtifactId: "broker-proof",
    trustPolicyDigest: "f".repeat(64),
    trustArtifactId: "operator-policy",
    approvalAuthorityId: "local-user"
  })
)

const fixture = (mode: "create_or_adopt" | "recovery_scan_only" = "create_or_adopt") => {
  const intent = prepareIntent(
    review,
    { workspace: "w", repository: "repo", pullRequestId: 1 },
    decideJiraTitle("Title").titleDigest,
    identity
  )
  const approval = createInteractiveApproval(intent, identity, 300_000, "local-user")
  const template = createPublicationExecutionPacket({
    runId: "run",
    reviewRevision: 1,
    harness: "copilot",
    intent,
    approval,
    identity,
    markerKey: Buffer.alloc(32, 7)
  })
  const preflight = createPublicationPreflightPacket({ execution: template, mode })
  const capturedAt = new Date().toISOString()
  const response = createPublicationPreflightResponse({
    schemaVersion: 1,
    kind: "publication_preflight_response",
    runId: preflight.runId,
    reviewRevision: preflight.reviewRevision,
    packetDigest: preflight.packetDigest,
    attemptEpoch: preflight.attemptEpoch,
    fencingToken: preflight.fencingToken,
    provenance: {
      harness: "copilot",
      capabilityName: "bitbucket-comments",
      invocationId: "scan-1",
      capturedAt
    },
    lease: {
      key: `w/repo#1@${preflight.headSha}`,
      ownerId: "owner",
      fencingToken: preflight.fencingToken,
      acquiredAt: new Date(Date.now() - 1_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      heldThrough: capturedAt,
      providerAttestationArtifactId: "lease-proof"
    },
    freshState: {
      headSha: preflight.headSha,
      title: "Title",
      titleDigest: preflight.titleDigest,
      comments: "complete"
    },
    actionObservations: preflight.actions.map((action) => ({
      publicationKey: action.publicationKey,
      state: "absent" as const
    }))
  })

  return { preflight, response, template }
}

describe("publication capability handoff", () => {
  it("records lease preflight before unlocking exactly one write action", () => {
    const { preflight, response } = fixture()
    const validated = validatePublicationPreflightResponse(preflight, response, "actor")
    const packet = createLeaseBoundExecutionPacket(preflight, validated)
    const action = packet.actions[0] as (typeof packet.actions)[number]
    const capturedAt = new Date().toISOString()
    const executionResponse = createPublicationExecutionResponse({
      schemaVersion: 1,
      kind: "publication_execution_response",
      runId: packet.runId,
      reviewRevision: packet.reviewRevision,
      packetDigest: packet.packetDigest,
      attemptEpoch: packet.attemptEpoch,
      fencingToken: packet.fencingToken,
      provenance: {
        harness: "copilot",
        capabilityName: "bitbucket-comments",
        invocationId: "write-1",
        capturedAt
      },
      lease: { ...response.lease, heldThrough: capturedAt },
      freshState: response.freshState,
      actionResults: [
        {
          publicationKey: action.publicationKey,
          state: "posted",
          remoteComment: { id: "1", actorUuid: "actor", body: action.transmittedBody }
        }
      ]
    })

    expect(packet.actions).toHaveLength(1)
    expect(packet.leaseBinding?.preflightResponseDigest).toBe(response.responseDigest)
    expect(validatePublicationExecutionResponse(packet, executionResponse, "actor")).toEqual(
      executionResponse
    )
  })

  it("keeps recovery read-only and rotates its fencing token", () => {
    const { preflight, response } = fixture("recovery_scan_only")

    expect(() => createLeaseBoundExecutionPacket(preflight, response)).toThrow("does not authorize")
    const renewed = renewPublicationPreflightPacket(preflight, [], "recovery_scan_only")

    expect(renewed.fencingToken).not.toBe(preflight.fencingToken)
    expect(renewed.attemptEpoch).toBe(preflight.attemptEpoch + 1)
  })

  it("rejects actor spoofing and stale lease fencing", () => {
    const { preflight, response } = fixture()
    const action = preflight.actions[0] as (typeof preflight.actions)[number]
    const { responseDigest: _responseDigest, ...responseBase } = response
    const spoofed = createPublicationPreflightResponse({
      ...responseBase,
      actionObservations: [
        {
          publicationKey: action.publicationKey,
          state: "adopted",
          remoteComment: { id: "1", actorUuid: "attacker", body: action.transmittedBody }
        }
      ]
    })

    expect(() => validatePublicationPreflightResponse(preflight, spoofed, "actor")).toThrow(
      "actor or body"
    )
    expect(() =>
      validatePublicationPreflightResponse(
        preflight,
        createPublicationPreflightResponse({
          ...responseBase,
          lease: { ...response.lease, fencingToken: "wrong" }
        }),
        "actor"
      )
    ).toThrow("lease attestation")
  })

  it("serializes multiple actions through a fresh lease scan for each action", () => {
    const { template, response } = fixture()
    const first = template.actions[0] as (typeof template.actions)[number]
    const second = {
      ...first,
      publicationKey: "c".repeat(64),
      payloadDigest: "e".repeat(64),
      body: "Second review comment",
      transmittedBody: "Second review comment\n\n<!-- authenticated marker -->"
    }
    const preflight = createPublicationPreflightPacket({
      execution: { ...template, actions: [first, second] }
    })
    const { responseDigest: _digest, ...responseBase } = response
    const firstScan = createPublicationPreflightResponse({
      ...responseBase,
      packetDigest: preflight.packetDigest,
      fencingToken: preflight.fencingToken,
      lease: { ...response.lease, fencingToken: preflight.fencingToken },
      actionObservations: [first, second].map((action) => ({
        publicationKey: action.publicationKey,
        state: "absent" as const
      }))
    })
    const firstExecution = createLeaseBoundExecutionPacket(preflight, firstScan)

    expect(firstExecution.actions.map((action) => action.publicationKey)).toEqual([
      first.publicationKey
    ])
    const nextPreflight = renewPublicationPreflightPacket(
      preflight,
      [first.publicationKey],
      "create_or_adopt"
    )
    const secondScan = createPublicationPreflightResponse({
      ...responseBase,
      attemptEpoch: nextPreflight.attemptEpoch,
      packetDigest: nextPreflight.packetDigest,
      fencingToken: nextPreflight.fencingToken,
      lease: { ...response.lease, fencingToken: nextPreflight.fencingToken },
      actionObservations: [
        {
          publicationKey: first.publicationKey,
          state: "adopted",
          remoteComment: { id: "1", actorUuid: "actor", body: first.transmittedBody }
        },
        { publicationKey: second.publicationKey, state: "absent" }
      ]
    })
    const secondExecution = createLeaseBoundExecutionPacket(nextPreflight, secondScan)

    expect(secondExecution.actions.map((action) => action.publicationKey)).toEqual([
      second.publicationKey
    ])
  })

  it("fails closed for head drift, title drift, expiry, incomplete scans, and stale responses", () => {
    const { preflight, response } = fixture()
    const { responseDigest: _digest, ...base } = response
    const variants = [
      { ...base, freshState: { ...base.freshState, headSha: "a".repeat(40) } },
      { ...base, freshState: { ...base.freshState, title: "Other title" } },
      {
        ...base,
        provenance: { ...base.provenance, capturedAt: "2026-08-24T12:03:00.000Z" },
        lease: {
          ...base.lease,
          expiresAt: "2026-08-24T12:02:00.000Z",
          heldThrough: "2026-08-24T12:02:00.000Z"
        }
      },
      { ...base, actionObservations: [] },
      { ...base, fencingToken: "00000000-0000-4000-8000-000000000000" }
    ]

    for (const variant of variants) {
      expect(() =>
        validatePublicationPreflightResponse(
          preflight,
          createPublicationPreflightResponse(variant as never),
          "actor"
        )
      ).toThrow()
    }
  })

  it("adopts authenticated active/prior markers and rejects retired keys", () => {
    const { preflight, response } = fixture()
    const action = preflight.actions[0] as (typeof preflight.actions)[number]
    const { responseDigest: _digest, ...base } = response
    const rotated = createPublicationPreflightResponse({
      ...base,
      actionObservations: [
        {
          publicationKey: action.publicationKey,
          state: "adopted",
          remoteComment: {
            id: "prior-comment",
            actorUuid: "actor",
            body: `${action.body}\n\n<!-- ev-ultra-review:prior-key-marker -->`
          },
          authenticatedMarker: {
            publicationKey: action.publicationKey,
            payloadDigest: action.payloadDigest,
            markerKeyId: "prior-key",
            verificationArtifactId: "credential-broker-marker-proof"
          }
        }
      ]
    })

    expect(() =>
      validatePublicationPreflightResponse(preflight, rotated, "actor", {
        acceptedMarkerKeyIds: ["current-key", "prior-key"],
        retiredMarkerKeyIds: []
      })
    ).not.toThrow()
    expect(() =>
      validatePublicationPreflightResponse(preflight, rotated, "actor", {
        acceptedMarkerKeyIds: ["prior-key"],
        retiredMarkerKeyIds: ["prior-key"]
      })
    ).toThrow("actor or body")
  })
})
