import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  createBitbucketPrHostArtifact,
  createJiraIssueHostArtifact
} from "../domain/host-artifact.js"
import { normalizeBitbucketPrSnapshot } from "../normalization/bitbucket.js"
import { ReviewService } from "./orchestrator.js"

const exec = promisify(execFile)

const git = async (root: string, args: string[]): Promise<string> =>
  (await exec("git", ["-C", root, ...args])).stdout.trim()

describe("local review", () => {
  it("finalizes all eight stages and reports a rule-backed changed secret", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-review-"))

    await exec("git", ["init", root])
    await exec("git", ["-C", root, "config", "user.email", "test@example.com"])
    await exec("git", ["-C", root, "config", "user.name", "Test"])
    await writeFile(path.join(root, "app.ts"), "export const value = 1;\n")
    await exec("git", ["-C", root, "add", "app.ts"])
    await exec("git", ["-C", root, "commit", "-m", "base"])
    await writeFile(
      path.join(root, "app.ts"),
      "export const value = 1;\nexport const apiKey = 'abcdefghijklmnop';\n"
    )
    const service = new ReviewService(root)
    const result = await service.reviewLocal({ kind: "working_tree" })

    expect(result.findings).toHaveLength(1)
    const events = await service.store.events(result.runId)
    const logs = (
      await readFile(path.join(service.store.runDir(result.runId), "logs.jsonl"), "utf8")
    )
      .trim()
      .split("\n")

    expect((await service.store.state(result.runId)).finalized).toBe(true)
    expect(logs).toHaveLength(events.length)
    expect(result.coverage.dimensions).toBeGreaterThanOrEqual(8)
  })

  it("reviews a digest-bound Bitbucket PR with title-derived Jira context", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-pr-review-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "test@example.com"])
    await git(root, ["config", "user.name", "Test"])
    await writeFile(path.join(root, "app.ts"), "export const value = 1;\n")
    await git(root, ["add", "app.ts"])
    await git(root, ["commit", "-m", "base"])
    const baseSha = await git(root, ["rev-parse", "HEAD"])

    await writeFile(
      path.join(root, "app.ts"),
      "export const value = 1;\nexport const apiKey = 'abcdefghijklmnop';\n"
    )
    await git(root, ["add", "app.ts"])
    await git(root, ["commit", "-m", "PROJ-123 change"])
    const headSha = await git(root, ["rev-parse", "HEAD"])
    const diff = await git(root, ["diff", "--binary", "--no-ext-diff", `${baseSha}...${headSha}`])
    const provenance = {
      harness: "copilot" as const,
      capabilityName: "existing-host-skill",
      invocationId: "invocation-1",
      capturedAt: "2026-08-23T12:00:00.000Z"
    }
    const bitbucket = createBitbucketPrHostArtifact(
      normalizeBitbucketPrSnapshot({
        workspace: "example",
        repository: "service",
        prId: 42,
        title: "PROJ-123 Prevent duplicate processing",
        state: "OPEN",
        authorUuid: "author",
        baseSha,
        headSha,
        diff,
        diffstat: [{ path: "app.ts", status: "modified", linesAdded: 1, linesRemoved: 0 }],
        comments: [],
        completeness: { diff: "complete", diffstat: "complete", comments: "complete" }
      }),
      provenance
    )
    const jira = createJiraIssueHostArtifact(
      {
        id: "10001",
        key: "PROJ-123",
        fields: {
          description: {
            type: "doc",
            content: [
              { type: "heading", content: [{ type: "text", text: "Acceptance Criteria" }] },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Duplicate processing is prevented" }]
                      }
                    ]
                  }
                ]
              }
            ]
          }
        },
        documentFormat: "adf",
        completeness: "complete"
      },
      provenance
    )
    const service = new ReviewService(root)

    await expect(
      service.reviewPullRequest({
        coordinates: "example/service#42",
        hostArtifacts: [bitbucket],
        runId: "missing-jira"
      })
    ).rejects.toThrow("missing=PROJ-123")
    expect((await service.store.events("missing-jira")).map((event) => event.type)).toEqual([
      "bootstrap_planned"
    ])

    const result = await service.reviewPullRequest({
      coordinates: "example/service#42",
      hostArtifacts: [bitbucket, jira]
    })
    const events = await service.store.events(result.runId)
    const openCodeResult = await service.reviewPullRequest({
      coordinates: "example/service#42",
      hostArtifacts: [bitbucket, jira].map((artifact, index) => ({
        ...artifact,
        provenance: {
          ...artifact.provenance,
          harness: "opencode" as const,
          invocationId: `opencode-invocation-${index}`
        }
      }))
    })
    const semanticResult = ({ runId: _, reviewDigest: __, ...semantic }: typeof result) => semantic

    expect(result.source).toBe("Bitbucket PR example/service#42")
    expect(result.intent).toContain("Duplicate processing is prevented")
    expect(result.findings).toHaveLength(1)
    expect(events.slice(0, 3).map((event) => event.type)).toEqual([
      "bootstrap_planned",
      "jira_title_decided",
      "run_planned"
    ])
    expect((await service.store.state(result.runId)).finalized).toBe(true)
    expect(result.limitations).toContain(
      "1 Jira acceptance criterion/criteria remain not_verified; remote publication is prohibited."
    )
    expect(semanticResult(openCodeResult)).toEqual(semanticResult(result))
  }, 15_000)
})
