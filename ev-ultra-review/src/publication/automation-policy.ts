import { realpath } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import { readOwnerOnlyJsonFile } from "../sources/host-artifact-file.js"

export const automationActionSchema = z.enum([
  "bitbucket.pr.comment.inline.issue",
  "bitbucket.pr.comment.top_level.clean",
  "bitbucket.pr.comment.reply.correction"
])

const automationPolicyInputSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("automation_policy"),
    allowedDestinations: z
      .array(
        z
          .object({
            workspace: z.string().min(1).max(128),
            repository: z.string().min(1).max(128)
          })
          .strict()
      )
      .min(1),
    allowedActions: z.array(automationActionSchema).min(1),
    publicationLeaseProviderId: z.string().min(1).max(256),
    identityBrokerCapabilityName: z.string().min(1).max(128),
    bitbucketCredentialHandleId: z.string().min(1).max(256),
    markerKeyHandleId: z.string().min(1).max(256),
    expectedActorUuid: z.string().min(1).max(256),
    markerKeyId: z.string().min(1).max(128),
    acceptedMarkerKeyIds: z.array(z.string().min(1).max(128)).min(1),
    retiredMarkerKeyIds: z.array(z.string().min(1).max(128)).default([]),
    protectedBaseRefs: z.array(z.string().regex(/^refs\/heads\/[A-Za-z0-9._/-]+$/u)).min(1),
    trustArtifactId: z.string().min(1).max(512),
    expiresAt: z.iso.datetime().optional()
  })
  .strict()

const loadedPolicyBaseSchema = automationPolicyInputSchema
  .extend({
    source: z.literal("explicit_cli_path"),
    canonicalPathDigest: z.string().length(64)
  })
  .strict()

export const trustedAutomationPolicySchema = loadedPolicyBaseSchema
  .extend({ policyDigest: z.string().length(64) })
  .strict()

export type AutomationAction = z.infer<typeof automationActionSchema>

export type TrustedAutomationPolicy = z.infer<typeof trustedAutomationPolicySchema>

const assertMarkerRotationPolicy = (
  policy: Pick<
    TrustedAutomationPolicy,
    "markerKeyId" | "acceptedMarkerKeyIds" | "retiredMarkerKeyIds"
  >
): void => {
  if (
    !policy.acceptedMarkerKeyIds.includes(policy.markerKeyId) ||
    policy.retiredMarkerKeyIds.includes(policy.markerKeyId) ||
    policy.acceptedMarkerKeyIds.some((key) => policy.retiredMarkerKeyIds.includes(key))
  ) {
    throw new Error("Automation marker-key rotation policy is inconsistent")
  }
}

export const automationPolicyDigest = (
  value: z.input<typeof automationPolicyInputSchema>
): string =>
  canonicalDigest.json("ev.automation-policy-input.v1", automationPolicyInputSchema.parse(value))

export const parseTrustedAutomationPolicy = (value: unknown): TrustedAutomationPolicy => {
  const policy = trustedAutomationPolicySchema.parse(value)
  const {
    source: _source,
    canonicalPathDigest: _canonicalPathDigest,
    policyDigest,
    ...policyInput
  } = policy

  if (automationPolicyDigest(policyInput) !== policyDigest) {
    throw new Error("Automation policy digest is not self-consistent")
  }

  if (policy.expiresAt && new Date(policy.expiresAt) <= new Date()) {
    throw new Error("Automation policy expired")
  }

  assertMarkerRotationPolicy(policy)

  return policy
}

export const loadExplicitAutomationPolicy = async (input: {
  file: string
  repositoryRoot: string
  pinnedDigest: string
}): Promise<TrustedAutomationPolicy> => {
  const repositoryRoot = await realpath(input.repositoryRoot)
  const policyPath = await realpath(path.resolve(input.file))
  const relative = path.relative(repositoryRoot, policyPath)

  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    throw new Error("Automation policy must resolve outside the reviewed worktree")
  }

  const policyInput = automationPolicyInputSchema.parse(await readOwnerOnlyJsonFile(policyPath))
  const policyDigest = automationPolicyDigest(policyInput)

  if (!/^[a-f0-9]{64}$/u.test(input.pinnedDigest) || input.pinnedDigest !== policyDigest) {
    throw new Error("Automation policy does not match the separately pinned digest")
  }

  return parseTrustedAutomationPolicy({
    ...policyInput,
    source: "explicit_cli_path",
    canonicalPathDigest: canonicalDigest.json("ev.automation-policy-path.v1", policyPath),
    policyDigest
  })
}

export const actionPermission = (
  kind: "inline_create" | "top_level_clean_create" | "reply_create"
): AutomationAction =>
  kind === "inline_create"
    ? "bitbucket.pr.comment.inline.issue"
    : kind === "top_level_clean_create"
      ? "bitbucket.pr.comment.top_level.clean"
      : "bitbucket.pr.comment.reply.correction"

export const assertAutomationIdentity = (
  policy: TrustedAutomationPolicy,
  identity: {
    provenance: { harness: "copilot" | "opencode"; capabilityName: string }
    expectedActorUuid: string
    markerKeyId: string
    bitbucketCredentialHandleId: string
    markerKeyHandleId: string
    trustSource: "interactive_credential_broker" | "automation_policy_broker"
    trustPolicyDigest: string
    trustArtifactId: string
  }
): void => {
  if (
    identity.trustSource !== "automation_policy_broker" ||
    identity.provenance.capabilityName !== policy.identityBrokerCapabilityName ||
    identity.expectedActorUuid !== policy.expectedActorUuid ||
    identity.markerKeyId !== policy.markerKeyId ||
    identity.bitbucketCredentialHandleId !== policy.bitbucketCredentialHandleId ||
    identity.markerKeyHandleId !== policy.markerKeyHandleId ||
    identity.trustPolicyDigest !== policy.policyDigest ||
    identity.trustArtifactId !== policy.trustArtifactId
  ) {
    throw new Error("Publication identity is not authorized by the automation policy")
  }
}

export const assertAutomationIntent = (
  policy: TrustedAutomationPolicy,
  intent: {
    destination: { workspace: string; repository: string }
    actions: Array<{ kind: "inline_create" | "top_level_clean_create" | "reply_create" }>
  },
  baseRef: string,
  leaseProviderId: string
): void => {
  if (
    !policy.allowedDestinations.some(
      (destination) =>
        destination.workspace === intent.destination.workspace &&
        destination.repository === intent.destination.repository
    ) ||
    !policy.protectedBaseRefs.includes(baseRef) ||
    leaseProviderId !== policy.publicationLeaseProviderId ||
    intent.actions.some((action) => !policy.allowedActions.includes(actionPermission(action.kind)))
  ) {
    throw new Error("Automation policy does not authorize the finalized publication intent")
  }
}
