import { describe, expect, it } from "vitest"
import { parseHostArtifact } from "../domain/host-artifact.js"
import { prepareHostArtifact } from "./host-artifact-preparer.js"

const provenance = {
  harness: "copilot" as const,
  capabilityName: "existing-bitbucket-skill",
  invocationId: "invocation-1",
  capturedAt: "2026-08-23T12:00:00.000Z"
}

describe("host artifact preparation", () => {
  it("normalizes a strict Bitbucket capability result and computes both digests", () => {
    const artifact = prepareHostArtifact(
      "scm.bitbucket.pr.read",
      {
        workspace: "Example",
        repository: "Service",
        prId: "42",
        title: "PROJ-123 Change",
        state: "open",
        authorUuid: "{AUTHOR}",
        baseSha: "A".repeat(40),
        headSha: "B".repeat(40),
        diff: "diff --git a/app.ts b/app.ts\r\n",
        diffstat: [{ path: "app.ts", status: "modified", linesAdded: "1", linesRemoved: "0" }],
        comments: [],
        completeness: { diff: true, diffstat: true, comments: true }
      },
      provenance
    )

    expect(parseHostArtifact(artifact)).toEqual(artifact)

    if (artifact.capabilityId === "scm.bitbucket.pr.read") {
      expect(artifact.payload.workspace).toBe("example")
      expect(artifact.payload.jiraKeys).toEqual(["PROJ-123"])
    }
  })

  it("rejects credential-bearing capability results", () => {
    expect(() =>
      prepareHostArtifact(
        "tracker.jira.issue.read",
        {
          id: "10001",
          key: "PROJ-123",
          fields: {},
          documentFormat: "adf",
          completeness: "complete",
          token: "must-not-cross"
        },
        provenance
      )
    ).toThrow()
  })
})
