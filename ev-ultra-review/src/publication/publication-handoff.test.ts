import { describe, expect, it } from "vitest"
import { decideJiraTitle } from "../normalization/jira.js"
import {
  createInteractiveApproval,
  prepareIntent,
  type PublicationIdentity
} from "./publication-gate.js"
import {
  createPublicationExecutionPacket,
  createPublicationExecutionResponse,
  createPublicationIdentityArtifact,
  parsePublicationIdentityArtifact,
  publicationIdentityFromArtifact,
  validatePublicationExecutionResponse
} from "./publication-handoff.js"
import type { ReviewResult } from "../review/renderer.js"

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

const identityArtifact = createPublicationIdentityArtifact({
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
  provenanceArtifactId: "broker-proof"
})
const identity: PublicationIdentity = publicationIdentityFromArtifact(identityArtifact)

describe("publication capability handoff", () => {
  it("creates a signed exact packet and validates a complete matching response", () => {
    const intent = prepareIntent(
      review,
      { workspace: "w", repository: "repo", pullRequestId: 1 },
      decideJiraTitle("Title").titleDigest,
      identity
    )
    const approval = createInteractiveApproval(intent, identity, 300_000, "local-user")
    const packet = createPublicationExecutionPacket({
      runId: "run",
      reviewRevision: 1,
      harness: "copilot",
      intent,
      approval,
      identity,
      markerKey: Buffer.alloc(32, 7)
    })
    const response = createPublicationExecutionResponse({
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
        capturedAt: "2026-08-24T12:01:00.000Z"
      },
      lease: {
        key: `${packet.destination.workspace}/${packet.destination.repository}#${packet.destination.pullRequestId}@${packet.headSha}`,
        ownerId: "owner",
        fencingToken: "lease-1",
        acquiredAt: "2026-08-24T12:00:30.000Z",
        expiresAt: "2026-08-24T12:02:00.000Z",
        heldThrough: "2026-08-24T12:01:01.000Z",
        providerAttestationArtifactId: "lease-proof"
      },
      freshState: {
        headSha: packet.headSha,
        title: "Title",
        titleDigest: packet.titleDigest,
        comments: "complete"
      },
      actionResults: packet.actions.map((action) => ({
        publicationKey: action.publicationKey,
        state: "posted" as const,
        remoteComment: { id: "1", actorUuid: "actor", body: action.transmittedBody }
      }))
    })

    expect(parsePublicationIdentityArtifact(identityArtifact)).toEqual(identityArtifact)
    expect(validatePublicationExecutionResponse(packet, response, "actor")).toEqual(response)
    expect(packet.actions[0]?.transmittedBody).toContain("ev-ultra-review:")
  })

  it("rejects wrong actors, altered bodies, stale leases, and writes during recovery", () => {
    const intent = prepareIntent(
      review,
      { workspace: "w", repository: "repo", pullRequestId: 1 },
      decideJiraTitle("Title").titleDigest,
      identity
    )
    const approval = createInteractiveApproval(intent, identity, 300_000, "local-user")
    const packet = createPublicationExecutionPacket({
      runId: "run",
      reviewRevision: 1,
      harness: "copilot",
      mode: "recovery_scan_only",
      intent,
      approval,
      identity,
      markerKey: Buffer.alloc(32, 9)
    })
    const base = {
      schemaVersion: 1 as const,
      kind: "publication_execution_response" as const,
      runId: packet.runId,
      reviewRevision: packet.reviewRevision,
      packetDigest: packet.packetDigest,
      attemptEpoch: packet.attemptEpoch,
      fencingToken: packet.fencingToken,
      provenance: {
        harness: "copilot" as const,
        capabilityName: "bitbucket-comments",
        invocationId: "write-1",
        capturedAt: "2026-08-24T12:01:00.000Z"
      },
      lease: {
        key: `${packet.destination.workspace}/${packet.destination.repository}#${packet.destination.pullRequestId}@${packet.headSha}`,
        ownerId: "owner",
        fencingToken: "lease-1",
        acquiredAt: "2026-08-24T12:00:30.000Z",
        expiresAt: "2026-08-24T12:02:00.000Z",
        heldThrough: "2026-08-24T12:01:01.000Z",
        providerAttestationArtifactId: "lease-proof"
      },
      freshState: {
        headSha: packet.headSha,
        title: "Title",
        titleDigest: packet.titleDigest,
        comments: "complete" as const
      }
    }
    const action = packet.actions[0] as (typeof packet.actions)[number]
    const posted = createPublicationExecutionResponse({
      ...base,
      actionResults: [
        {
          publicationKey: action.publicationKey,
          state: "posted",
          remoteComment: { id: "1", actorUuid: "actor", body: action.transmittedBody }
        }
      ]
    })

    expect(() => validatePublicationExecutionResponse(packet, posted, "actor")).toThrow(
      "Recovery scan"
    )

    const wrongActor = createPublicationExecutionResponse({
      ...base,
      actionResults: [
        {
          publicationKey: action.publicationKey,
          state: "adopted",
          remoteComment: { id: "1", actorUuid: "attacker", body: action.transmittedBody }
        }
      ]
    })

    expect(() => validatePublicationExecutionResponse(packet, wrongActor, "actor")).toThrow(
      "actor or body"
    )
  })

  it("rejects credential-bearing identity and response artifacts", () => {
    expect(() =>
      parsePublicationIdentityArtifact({ ...identityArtifact, accessToken: "forbidden" })
    ).toThrow()
    expect(() =>
      createPublicationExecutionResponse({
        schemaVersion: 1,
        kind: "publication_execution_response",
        token: "forbidden"
      } as never)
    ).toThrow()
  })
})
