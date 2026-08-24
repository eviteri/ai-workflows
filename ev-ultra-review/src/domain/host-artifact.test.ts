import { describe, expect, it } from "vitest"
import { normalizeBitbucketPrSnapshot } from "../normalization/bitbucket.js"
import { hostArtifactPayloadDigest, parseHostArtifact } from "./host-artifact.js"

const bitbucketArtifact = () => {
  const value = {
    schemaVersion: 1 as const,
    capabilityId: "scm.bitbucket.pr.read" as const,
    operation: "pr.snapshot" as const,
    provenance: {
      harness: "copilot" as const,
      capabilityName: "installed-bitbucket-skill",
      invocationId: "invocation-1",
      capturedAt: "2026-08-23T12:00:00.000Z"
    },
    payload: normalizeBitbucketPrSnapshot({
      workspace: "example",
      repository: "service",
      prId: 42,
      title: "PROJ-123 Prevent duplicate processing",
      state: "OPEN",
      authorUuid: "author-uuid",
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
      diff: "diff --git a/file.ts b/file.ts",
      diffstat: [{ path: "file.ts", status: "modified", linesAdded: 1, linesRemoved: 0 }],
      comments: [],
      completeness: { diff: "complete", diffstat: "complete", comments: "complete" }
    })
  }

  return { ...value, payloadDigest: hostArtifactPayloadDigest(value) }
}

describe("host capability artifacts", () => {
  it("accepts a complete digest-bound artifact from an existing harness capability", () => {
    const artifact = parseHostArtifact(bitbucketArtifact())

    expect(artifact.capabilityId).toBe("scm.bitbucket.pr.read")

    if (artifact.capabilityId === "scm.bitbucket.pr.read") {
      expect(artifact.payload.prId).toBe(42)
    }
  })

  it("rejects payload changes after the host artifact was created", () => {
    const artifact = bitbucketArtifact()

    expect(() =>
      parseHostArtifact({ ...artifact, payload: { ...artifact.payload, title: "Changed" } })
    ).toThrow("payload digest mismatch")
  })

  it("rejects credential fields that are outside the normalized contract", () => {
    const artifact = bitbucketArtifact()

    expect(() => parseHostArtifact({ ...artifact, credential: "secret" })).toThrow()
  })
})
