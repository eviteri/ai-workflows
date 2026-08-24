import { describe, expect, it } from "vitest"
import { normalizeBitbucketPrSnapshot } from "./bitbucket.js"

const rawSnapshot = () => ({
  workspace: " Example ",
  repository: " Service ",
  prId: "42",
  title: "PROJ-123 and PROJ-456 prevent duplicates",
  state: "open",
  authorUuid: "{AUTHOR-UUID}",
  baseSha: "A".repeat(40),
  headSha: "B".repeat(40),
  diff: "diff --git a/a.ts b/a.ts\r\n+change\r\n",
  diffstat: [
    { path: "z.ts", status: "removed", linesAdded: "0", linesRemoved: "2" },
    { path: "a.ts", status: "modified", linesAdded: 1, linesRemoved: 0 }
  ],
  comments: [
    { id: "2", actorUuid: "{SECOND}", body: "later\r\n" },
    { id: 1, actorUuid: "{FIRST}", body: "earlier" }
  ],
  completeness: { diff: true, diffstat: "complete", comments: true }
})

describe("Bitbucket PR normalization", () => {
  it("produces a stable complete snapshot from host capability output", () => {
    const snapshot = normalizeBitbucketPrSnapshot(rawSnapshot())

    expect(snapshot.workspace).toBe("example")
    expect(snapshot.repository).toBe("service")
    expect(snapshot.jiraKeys).toEqual(["PROJ-123", "PROJ-456"])
    expect(snapshot.baseSha).toBe("a".repeat(40))
    expect(snapshot.diff).not.toContain("\r")
    expect(snapshot.diffstat.map((entry) => entry.path)).toEqual(["a.ts", "z.ts"])
    expect(snapshot.diffstat[1]?.status).toBe("deleted")
    expect(snapshot.comments.map((comment) => comment.id)).toEqual([1, 2])
    expect(snapshot.snapshotDigest).toHaveLength(64)
  })

  it("rejects incomplete host results", () => {
    const input = rawSnapshot()

    expect(() =>
      normalizeBitbucketPrSnapshot({
        ...input,
        completeness: { ...input.completeness, comments: false }
      })
    ).toThrow()
  })

  it("rejects duplicate comments and unsafe diffstat paths", () => {
    const input = rawSnapshot()

    expect(() =>
      normalizeBitbucketPrSnapshot({
        ...input,
        comments: [input.comments[0], input.comments[0]]
      })
    ).toThrow("duplicate comment IDs")
    expect(() =>
      normalizeBitbucketPrSnapshot({
        ...input,
        diffstat: [{ ...input.diffstat[0], path: "../secret" }]
      })
    ).toThrow("Invalid Bitbucket diffstat path")
  })
})
