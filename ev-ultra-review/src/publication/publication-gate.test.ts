import { describe, expect, it } from "vitest"
import { canonicalDigest } from "../security/canonical-digest.js"
import {
  PublicationGate,
  createInteractiveApproval,
  prepareCorrectionIntent,
  prepareIntent,
  type PublicationIdentity
} from "./publication-gate.js"
import type { ReviewResult } from "../review/renderer.js"
const identityBase = {
  expectedActorUuid: "actor",
  markerKeyId: "key",
  bitbucketCredentialHandleId: "bb",
  markerKeyHandleId: "hmac",
  trustSource: "interactive_credential_broker" as const,
  provenanceArtifactId: "p"
}
const identity: PublicationIdentity = {
  ...identityBase,
  identityDigest: canonicalDigest.json("ev.publication-identity.v1", identityBase)
}
const result: ReviewResult = {
  runId: "r",
  source: "range",
  scopeDigest: "s",
  baseSha: "a",
  headSha: "b",
  intent: "none",
  findings: [],
  checks: [],
  coverage: { total: 1, inspected: 1, excluded: 0, unsupported: 0, dimensions: 8 },
  limitations: [],
  reviewDigest: "d"
}

describe("publication authority", () => {
  it("permits a clean comment only with matching one-time approval", () => {
    const intent = prepareIntent(
      result,
      { workspace: "w", repository: "r", pullRequestId: 1 },
      "t",
      identity
    )

    expect(intent.actions).toHaveLength(1)
    expect(intent.actions[0]?.body).toBe("Looks good to me — no problems found.")
    const gate = new PublicationGate()
    const approval = createInteractiveApproval(intent, identity)

    expect(gate.approve(intent, identity, approval).intentDigest).toBe(intent.intentDigest)
    expect(() => gate.approve(intent, identity, approval)).toThrow(/replay/)
  })
  it("blocks clean publication for partial review", () => {
    expect(() =>
      prepareIntent(
        { ...result, limitations: ["unsupported binary"] },
        { workspace: "w", repository: "r", pullRequestId: 1 },
        "t",
        identity
      )
    ).toThrow(/Partial/)
  })

  it("creates an explicit reply that preserves superseded finding provenance", () => {
    const intent = prepareCorrectionIntent({
      destination: { workspace: "w", repository: "r", pullRequestId: 1 },
      headSha: "b".repeat(40),
      titleDigest: "t".repeat(64),
      reviewRevision: 2,
      identity,
      prior: {
        findingId: "finding-1",
        publicationKey: "p".repeat(64),
        payloadDigest: "d".repeat(64),
        remoteCommentId: "42"
      },
      correctionKind: "withdrawn",
      explanation: "Fresh counterevidence shows the reported path is guarded.",
      evidenceDigests: ["e".repeat(64)]
    })

    expect(intent.actions).toMatchObject([
      {
        kind: "reply_create",
        parentCommentId: "42",
        supersedesPublicationKey: "p".repeat(64),
        correctionKind: "withdrawn"
      }
    ])
    expect(intent.actions[0]?.body).toContain("This finding is withdrawn")
  })
})
