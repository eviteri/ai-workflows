import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import { readOwnerOnlyJsonFile } from "../sources/host-artifact-file.js"
import {
  assertProductionReleaseBinding,
  parseTrustedProductionReleaseAuthorization,
  trustedProductionReleaseAuthorizationSchema
} from "./production-release-authorization.js"

const execFileAsync = promisify(execFile)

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
            repository: z.string().min(1).max(128),
            environment: z.enum(["non_production", "production"])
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
    qualification: z
      .object({
        harness: z.enum(["copilot", "opencode"]),
        requiredLevel: z.enum(["contract_ready", "non_production_live_qualified"]),
        qualificationDigest: z.string().regex(/^[a-f0-9]{64}$/u)
      })
      .strict(),
    expiresAt: z.iso.datetime().optional()
  })
  .strict()

const trustedAutomationPolicyShapeSchema = automationPolicyInputSchema
  .extend({
    source: z.enum(["explicit_cli_path", "protected_base_revision"]),
    canonicalPathDigest: z.string().length(64),
    protectedBaseRef: z.string().min(1).max(512).optional(),
    protectedBaseSha: z
      .string()
      .regex(/^[a-f0-9]{40,64}$/u)
      .optional(),
    protectedBasePolicyPath: z.string().min(1).max(1024).optional(),
    policyDigest: z.string().length(64),
    productionReleaseAuthorization: trustedProductionReleaseAuthorizationSchema.optional()
  })
  .strict()

export const trustedAutomationPolicySchema = trustedAutomationPolicyShapeSchema.superRefine(
  (policy, context) => {
    const protectedFields = [
      policy.protectedBaseRef,
      policy.protectedBaseSha,
      policy.protectedBasePolicyPath
    ]
    const valid =
      policy.source === "protected_base_revision"
        ? protectedFields.every(Boolean)
        : protectedFields.every((field) => field === undefined)

    if (!valid) {
      context.addIssue({
        code: "custom",
        message: "Automation policy source metadata is inconsistent"
      })
    }
  }
)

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
    protectedBaseRef: _protectedBaseRef,
    protectedBaseSha: _protectedBaseSha,
    protectedBasePolicyPath: _protectedBasePolicyPath,
    productionReleaseAuthorization: _productionReleaseAuthorization,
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

  if (policy.productionReleaseAuthorization) {
    assertProductionReleaseBinding(policy, policy.productionReleaseAuthorization)
  }

  return policy
}

export const attachProductionReleaseAuthorization = (
  policyValue: unknown,
  authorizationValue: unknown
): TrustedAutomationPolicy => {
  const policy = parseTrustedAutomationPolicy(policyValue)
  const authorization = parseTrustedProductionReleaseAuthorization(authorizationValue)

  assertProductionReleaseBinding(policy, authorization)

  return parseTrustedAutomationPolicy({
    ...policy,
    productionReleaseAuthorization: authorization
  })
}

export const assertAutomationAuthorityReady = (policy: TrustedAutomationPolicy): void => {
  const productionDestinations = policy.allowedDestinations.filter(
    (destination) => destination.environment === "production"
  )

  if (productionDestinations.length === 0) {
    if (policy.productionReleaseAuthorization) {
      throw new Error("Non-production automation policy must not carry production authority")
    }

    return
  }

  if (!policy.productionReleaseAuthorization) {
    throw new Error("Production automation requires a separately pinned release authorization")
  }

  assertProductionReleaseBinding(policy, policy.productionReleaseAuthorization)
}

const git = async (root: string, argv: string[]): Promise<string> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "utf8",
    maxBuffer: 1_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

const gitBytes = async (root: string, argv: string[]): Promise<Buffer> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "buffer",
    maxBuffer: 1_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

const protectedPolicyPath = (value: string): string => {
  const normalized = value.replaceAll("\\", "/")

  if (
    path.posix.isAbsolute(normalized) ||
    normalized.startsWith(".git/") ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Protected-base automation policy path is unsafe")
  }

  return normalized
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

export const loadProtectedBaseAutomationPolicy = async (input: {
  repositoryRoot: string
  protectedBaseRef: string
  policyPath: string
  pinnedDigest: string
}): Promise<TrustedAutomationPolicy> => {
  if (!/^refs\/(?:heads|remotes)\/[A-Za-z0-9._/-]+$/u.test(input.protectedBaseRef)) {
    throw new Error("Protected-base policy requires a full trusted heads/remotes Git ref")
  }

  const root = await realpath(
    (await git(input.repositoryRoot, ["rev-parse", "--show-toplevel"])).trim()
  )

  await git(root, ["check-ref-format", input.protectedBaseRef])

  const policyPath = protectedPolicyPath(input.policyPath)
  const protectedBaseSha = (
    await git(root, ["rev-parse", "--verify", `${input.protectedBaseRef}^{commit}`])
  ).trim()
  const bytes = await gitBytes(root, ["show", `${protectedBaseSha}:${policyPath}`])
  let raw: unknown

  try {
    raw = JSON.parse(bytes.toString("utf8"))
  } catch {
    throw new Error("Protected-base automation policy is not valid JSON")
  }

  const policyInput = automationPolicyInputSchema.parse(raw)
  const policyDigest = automationPolicyDigest(policyInput)

  if (!/^[a-f0-9]{64}$/u.test(input.pinnedDigest) || input.pinnedDigest !== policyDigest) {
    throw new Error("Automation policy does not match the separately pinned digest")
  }

  return parseTrustedAutomationPolicy({
    ...policyInput,
    source: "protected_base_revision",
    canonicalPathDigest: canonicalDigest.json("ev.automation-policy-protected-base.v1", {
      repositoryRoot: root,
      protectedBaseRef: input.protectedBaseRef,
      protectedBaseSha,
      policyPath
    }),
    protectedBaseRef: input.protectedBaseRef,
    protectedBaseSha,
    protectedBasePolicyPath: policyPath,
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

export const assertAutomationPolicyContinuation = (
  storedValue: unknown,
  currentValue: unknown,
  prBaseSha?: string
): TrustedAutomationPolicy => {
  const stored = parseTrustedAutomationPolicy(storedValue)
  const current = parseTrustedAutomationPolicy(currentValue)

  if (
    current.policyDigest !== stored.policyDigest ||
    current.source !== stored.source ||
    current.canonicalPathDigest !== stored.canonicalPathDigest ||
    current.protectedBaseSha !== stored.protectedBaseSha ||
    current.productionReleaseAuthorization?.authorizationDigest !==
      stored.productionReleaseAuthorization?.authorizationDigest ||
    current.productionReleaseAuthorization?.canonicalPathDigest !==
      stored.productionReleaseAuthorization?.canonicalPathDigest ||
    (prBaseSha !== undefined &&
      current.source === "protected_base_revision" &&
      current.protectedBaseSha !== prBaseSha)
  ) {
    throw new Error("Automated publication policy expired, drifted, or changed source")
  }

  return current
}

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
    identity.provenance.harness !== policy.qualification.harness ||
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
  assertAutomationAuthorityReady(policy)
  const destinationPolicy = policy.allowedDestinations.find(
    (destination) =>
      destination.workspace === intent.destination.workspace &&
      destination.repository === intent.destination.repository
  )

  if (
    !destinationPolicy ||
    !policy.protectedBaseRefs.includes(baseRef) ||
    leaseProviderId !== policy.publicationLeaseProviderId ||
    intent.actions.some((action) => !policy.allowedActions.includes(actionPermission(action.kind)))
  ) {
    throw new Error("Automation policy does not authorize the finalized publication intent")
  }

  if (
    destinationPolicy.environment === "production" &&
    !policy.productionReleaseAuthorization?.allowedDestinations.some(
      (destination) =>
        destination.workspace === intent.destination.workspace &&
        destination.repository === intent.destination.repository
    )
  ) {
    throw new Error("Production release authorization does not cover the publication destination")
  }
}
