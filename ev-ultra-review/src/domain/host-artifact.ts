import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"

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

export const bitbucketPrHostArtifactSchema = z
  .object({
    schemaVersion: z.literal(1),
    capabilityId: z.literal("scm.bitbucket.pr.read"),
    operation: z.literal("pr.snapshot"),
    provenance: provenanceSchema,
    payload: z
      .object({
        workspace: z.string().min(1),
        repository: z.string().min(1),
        prId: z.number().int().positive(),
        title: z.string(),
        state: z.string().min(1),
        authorUuid: z.string().min(1),
        baseSha: shaSchema,
        headSha: shaSchema,
        diff: z.string(),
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
          .object({ diff: z.literal("complete"), comments: z.literal("complete") })
          .strict()
      })
      .strict(),
    payloadDigest: digestSchema
  })
  .strict()

export const jiraIssueHostArtifactSchema = z
  .object({
    schemaVersion: z.literal(1),
    capabilityId: z.literal("tracker.jira.issue.read"),
    operation: z.literal("issue.snapshot"),
    provenance: provenanceSchema,
    payload: z
      .object({
        id: z.string().min(1),
        key: z.string().regex(/^[A-Z][A-Z0-9]+-\d+$/u),
        fields: z.record(z.string(), z.unknown()),
        documentFormat: z.literal("adf"),
        completeness: z.literal("complete")
      })
      .strict(),
    payloadDigest: digestSchema
  })
  .strict()

export const hostArtifactSchema = z.discriminatedUnion("capabilityId", [
  bitbucketPrHostArtifactSchema,
  jiraIssueHostArtifactSchema
])

export type HostArtifact = z.infer<typeof hostArtifactSchema>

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

  return artifact
}
