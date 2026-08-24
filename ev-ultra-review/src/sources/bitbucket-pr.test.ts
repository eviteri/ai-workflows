import { describe, expect, it } from "vitest"
import {
  createBitbucketPrHostArtifact,
  createJiraIssueHostArtifact
} from "../domain/host-artifact.js"
import { normalizeBitbucketPrSnapshot } from "../normalization/bitbucket.js"
import {
  parseBitbucketPrCoordinates,
  validateLocalJiraHostArtifacts,
  validatePullRequestHostArtifacts
} from "./bitbucket-pr.js"

const provenance = (harness: "copilot" | "opencode") => ({
  harness,
  capabilityName: "existing-host-skill",
  invocationId: `${harness}-invocation`,
  capturedAt: "2026-08-23T12:00:00.000Z"
})

const bitbucket = createBitbucketPrHostArtifact(
  normalizeBitbucketPrSnapshot({
    workspace: "Example",
    repository: "Service",
    prId: 42,
    title: "PROJ-123 Prevent duplicate processing",
    state: "OPEN",
    authorUuid: "author",
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    diff: "diff --git a/app.ts b/app.ts",
    diffstat: [{ path: "app.ts", status: "modified", linesAdded: 1, linesRemoved: 0 }],
    comments: [],
    completeness: { diff: "complete", diffstat: "complete", comments: "complete" }
  }),
  provenance("copilot")
)
const jira = createJiraIssueHostArtifact(
  {
    id: "10001",
    key: "PROJ-123",
    fields: {},
    documentFormat: "adf",
    completeness: "complete"
  },
  provenance("copilot")
)

describe("Bitbucket PR host artifact transaction", () => {
  it("accepts exact coordinates and every title-derived Jira issue", () => {
    const coordinates = parseBitbucketPrCoordinates("Example/Service#42")
    const accepted = validatePullRequestHostArtifacts(coordinates, [jira, bitbucket])

    expect(accepted.bitbucket).toBe(bitbucket)
    expect(accepted.jira).toEqual([jira])
  })

  it("fails closed when title-derived Jira context is missing", () => {
    expect(() =>
      validatePullRequestHostArtifacts(parseBitbucketPrCoordinates("example/service#42"), [
        bitbucket
      ])
    ).toThrow("missing=PROJ-123")
  })

  it("rejects artifacts mixed across harness sessions", () => {
    expect(() =>
      validatePullRequestHostArtifacts(parseBitbucketPrCoordinates("example/service#42"), [
        bitbucket,
        { ...jira, provenance: provenance("opencode") }
      ])
    ).toThrow("active harness")
  })
})

describe("local Jira host artifact transaction", () => {
  it("accepts exact explicit keys in requested order", () => {
    const second = createJiraIssueHostArtifact(
      {
        id: "10002",
        key: "PROJ-2",
        fields: {},
        documentFormat: "adf",
        completeness: "complete"
      },
      provenance("copilot")
    )
    const accepted = validateLocalJiraHostArtifacts(["proj-2", "PROJ-123"], [jira, second])

    expect(accepted.jira.map((artifact) => artifact.payload.key)).toEqual(["PROJ-2", "PROJ-123"])
    expect(accepted.harness).toBe("copilot")
  })

  it("rejects missing, unexpected, and cross-harness Jira artifacts", () => {
    expect(() => validateLocalJiraHostArtifacts(["PROJ-123", "PROJ-2"], [jira])).toThrow(
      "missing=PROJ-2"
    )
    expect(() => validateLocalJiraHostArtifacts(["PROJ-2"], [jira])).toThrow("unexpected=PROJ-123")
    const second = createJiraIssueHostArtifact(
      {
        id: "10002",
        key: "PROJ-2",
        fields: {},
        documentFormat: "adf",
        completeness: "complete"
      },
      provenance("opencode")
    )

    expect(() => validateLocalJiraHostArtifacts(["PROJ-123", "PROJ-2"], [jira, second])).toThrow(
      "active harness"
    )
  })
})
