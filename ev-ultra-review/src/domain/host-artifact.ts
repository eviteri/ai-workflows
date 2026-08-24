import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import { extractJiraKeys } from "../normalization/jira.js"

const harnessSchema = z.enum(["copilot", "opencode"])
const shaSchema = z.string().regex(/^[a-f0-9]{7,64}$/u)
const digestSchema = z.string().length(64)

const provenanceSchema = z
  .object({
    harness: harnessSchema,
    capabilityName: z.string().min(1).max(128),
    invocationId: z.string().min(1).max(256),
    capturedAt: z.iso.datetime()
  })
  .strict()

export type HostArtifactProvenance = z.infer<typeof provenanceSchema>

export const normalizedBitbucketPrSnapshotSchema = z
  .object({
    workspace: z.string().min(1),
    repository: z.string().min(1),
    prId: z.number().int().positive(),
    title: z.string(),
    jiraKeys: z.array(z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/u)),
    state: z.string().min(1),
    authorUuid: z.string().min(1),
    baseSha: shaSchema,
    baseRef: z
      .string()
      .regex(/^refs\/heads\/[A-Za-z0-9._/-]+$/u)
      .optional(),
    headSha: shaSchema,
    diff: z.string(),
    diffstat: z.array(
      z
        .object({
          path: z.string().min(1),
          status: z.enum(["added", "modified", "deleted", "renamed", "binary"]),
          linesAdded: z.number().int().nonnegative(),
          linesRemoved: z.number().int().nonnegative()
        })
        .strict()
    ),
    comments: z.array(
      z
        .object({
          id: z.number().int().positive(),
          actorUuid: z.string(),
          body: z.string()
        })
        .strict()
    ),
    completeness: z
      .object({
        diff: z.literal("complete"),
        diffstat: z.literal("complete"),
        comments: z.literal("complete")
      })
      .strict(),
    snapshotDigest: digestSchema
  })
  .strict()

export type NormalizedBitbucketPrSnapshot = z.infer<typeof normalizedBitbucketPrSnapshotSchema>

export const bitbucketSnapshotDigest = (
  value: Omit<NormalizedBitbucketPrSnapshot, "snapshotDigest">
): string => canonicalDigest.json("ev.bitbucket-pr-snapshot.v1", value)

export const bitbucketPrHostArtifactSchema = z
  .object({
    schemaVersion: z.literal(1),
    capabilityId: z.literal("scm.bitbucket.pr.read"),
    operation: z.literal("pr.snapshot"),
    provenance: provenanceSchema,
    payload: normalizedBitbucketPrSnapshotSchema,
    payloadDigest: digestSchema
  })
  .strict()

export const jiraIssuePayloadSchema = z
  .object({
    id: z.string().min(1),
    key: z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/u),
    fields: z.record(z.string(), z.unknown()),
    documentFormat: z.literal("adf"),
    completeness: z.literal("complete")
  })
  .strict()

export type JiraIssuePayload = z.infer<typeof jiraIssuePayloadSchema>

export const jiraIssueHostArtifactSchema = z
  .object({
    schemaVersion: z.literal(1),
    capabilityId: z.literal("tracker.jira.issue.read"),
    operation: z.literal("issue.snapshot"),
    provenance: provenanceSchema,
    payload: jiraIssuePayloadSchema,
    payloadDigest: digestSchema
  })
  .strict()

export const hostArtifactSchema = z.discriminatedUnion("capabilityId", [
  bitbucketPrHostArtifactSchema,
  jiraIssueHostArtifactSchema
])

export type HostArtifact = z.infer<typeof hostArtifactSchema>

export type BitbucketPrHostArtifact = z.infer<typeof bitbucketPrHostArtifactSchema>

export type JiraIssueHostArtifact = z.infer<typeof jiraIssueHostArtifactSchema>

export const hostArtifactPayloadDigest = (
  value: Pick<HostArtifact, "capabilityId" | "operation" | "payload">
): string =>
  canonicalDigest.json("ev.host-artifact-payload.v1", {
    capabilityId: value.capabilityId,
    operation: value.operation,
    payload: value.payload
  })

export const parseHostArtifact = (value: unknown): HostArtifact => {
  const artifact = hostArtifactSchema.parse(value)
  const actualDigest = hostArtifactPayloadDigest(artifact)

  if (artifact.payloadDigest !== actualDigest) {
    throw new Error("Host artifact payload digest mismatch")
  }

  if (artifact.capabilityId === "scm.bitbucket.pr.read") {
    const { snapshotDigest, ...snapshot } = artifact.payload

    if (snapshotDigest !== bitbucketSnapshotDigest(snapshot)) {
      throw new Error("Bitbucket snapshot digest mismatch")
    }

    if (
      JSON.stringify(artifact.payload.jiraKeys) !==
      JSON.stringify(extractJiraKeys(artifact.payload.title))
    ) {
      throw new Error("Bitbucket title-derived Jira keys mismatch")
    }
  }

  return artifact
}

export const createBitbucketPrHostArtifact = (
  payload: NormalizedBitbucketPrSnapshot,
  provenance: HostArtifactProvenance
): BitbucketPrHostArtifact => {
  const value = {
    schemaVersion: 1 as const,
    capabilityId: "scm.bitbucket.pr.read" as const,
    operation: "pr.snapshot" as const,
    provenance,
    payload
  }

  return bitbucketPrHostArtifactSchema.parse({
    ...value,
    payloadDigest: hostArtifactPayloadDigest(value)
  })
}

export const createJiraIssueHostArtifact = (
  payload: JiraIssuePayload,
  provenance: HostArtifactProvenance
): JiraIssueHostArtifact => {
  const value = {
    schemaVersion: 1 as const,
    capabilityId: "tracker.jira.issue.read" as const,
    operation: "issue.snapshot" as const,
    provenance,
    payload: jiraIssuePayloadSchema.parse(payload)
  }

  return jiraIssueHostArtifactSchema.parse({
    ...value,
    payloadDigest: hostArtifactPayloadDigest(value)
  })
}
