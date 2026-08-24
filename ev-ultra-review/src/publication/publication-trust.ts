import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"

const policyBaseSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("publication_trust_policy"),
    harness: z.enum(["copilot", "opencode"]),
    capabilityName: z.string().min(1).max(128),
    expectedActorUuid: z.string().min(1).max(256),
    markerKeyId: z.string().min(1).max(128),
    bitbucketCredentialHandleId: z.string().min(1).max(256),
    markerKeyHandleId: z.string().min(1).max(256),
    trustArtifactId: z.string().min(1).max(512),
    approvalAuthorityId: z.string().min(1).max(512),
    expiresAt: z.iso.datetime().optional()
  })
  .strict()

export const publicationTrustPolicySchema = policyBaseSchema
  .extend({ policyDigest: z.string().length(64) })
  .strict()

export type PublicationTrustPolicy = z.infer<typeof publicationTrustPolicySchema>

export const createPublicationTrustPolicy = (
  value: z.input<typeof policyBaseSchema>
): PublicationTrustPolicy => {
  const parsed = policyBaseSchema.parse(value)

  return publicationTrustPolicySchema.parse({
    ...parsed,
    policyDigest: canonicalDigest.json("ev.publication-trust-policy.v1", parsed)
  })
}

export const parsePublicationTrustPolicy = (value: unknown): PublicationTrustPolicy => {
  const policy = publicationTrustPolicySchema.parse(value)
  const { policyDigest, ...base } = policy

  if (policyDigest !== canonicalDigest.json("ev.publication-trust-policy.v1", base)) {
    throw new Error("Publication trust policy digest mismatch")
  }

  if (policy.expiresAt && new Date(policy.expiresAt) <= new Date()) {
    throw new Error("Publication trust policy expired")
  }

  return policy
}

export const assertTrustedPublicationIdentity = (
  policy: PublicationTrustPolicy,
  identity: {
    provenance: { harness: "copilot" | "opencode"; capabilityName: string }
    expectedActorUuid: string
    markerKeyId: string
    bitbucketCredentialHandleId: string
    markerKeyHandleId: string
    trustPolicyDigest: string
    trustArtifactId: string
    approvalAuthorityId: string
  }
): void => {
  if (
    identity.provenance.harness !== policy.harness ||
    identity.provenance.capabilityName !== policy.capabilityName ||
    identity.expectedActorUuid !== policy.expectedActorUuid ||
    identity.markerKeyId !== policy.markerKeyId ||
    identity.bitbucketCredentialHandleId !== policy.bitbucketCredentialHandleId ||
    identity.markerKeyHandleId !== policy.markerKeyHandleId ||
    identity.trustPolicyDigest !== policy.policyDigest ||
    identity.trustArtifactId !== policy.trustArtifactId ||
    identity.approvalAuthorityId !== policy.approvalAuthorityId
  ) {
    throw new Error("Publication identity is not authorized by the pinned trust policy")
  }
}
