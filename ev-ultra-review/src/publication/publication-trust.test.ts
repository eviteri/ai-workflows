import { describe, expect, it } from "vitest"
import {
  assertTrustedPublicationIdentity,
  createPublicationTrustPolicy,
  parsePublicationTrustPolicy
} from "./publication-trust.js"

const policy = createPublicationTrustPolicy({
  schemaVersion: 1,
  kind: "publication_trust_policy",
  harness: "copilot",
  capabilityName: "credential-broker",
  expectedActorUuid: "actor",
  markerKeyId: "key-1",
  bitbucketCredentialHandleId: "bitbucket-handle",
  markerKeyHandleId: "marker-handle",
  trustArtifactId: "operator-policy",
  approvalAuthorityId: "local-user"
})

describe("publication trust policy", () => {
  it("pins every security-relevant identity field", () => {
    expect(() =>
      assertTrustedPublicationIdentity(policy, {
        provenance: { harness: "copilot", capabilityName: "credential-broker" },
        expectedActorUuid: "actor",
        markerKeyId: "key-1",
        bitbucketCredentialHandleId: "bitbucket-handle",
        markerKeyHandleId: "marker-handle",
        trustPolicyDigest: policy.policyDigest,
        trustArtifactId: policy.trustArtifactId,
        approvalAuthorityId: policy.approvalAuthorityId
      })
    ).not.toThrow()
  })

  it("rejects tampered policies and broker substitutions", () => {
    expect(() => parsePublicationTrustPolicy({ ...policy, expectedActorUuid: "other" })).toThrow(
      "digest mismatch"
    )
    expect(() =>
      assertTrustedPublicationIdentity(policy, {
        provenance: { harness: "copilot", capabilityName: "other-broker" },
        expectedActorUuid: "actor",
        markerKeyId: "key-1",
        bitbucketCredentialHandleId: "bitbucket-handle",
        markerKeyHandleId: "marker-handle",
        trustPolicyDigest: policy.policyDigest,
        trustArtifactId: policy.trustArtifactId,
        approvalAuthorityId: policy.approvalAuthorityId
      })
    ).toThrow("not authorized")
  })
})
