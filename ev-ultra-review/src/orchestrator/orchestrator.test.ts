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
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ scripts: { test: "vitest run", typecheck: "tsc --noEmit" } })
    )
    await exec("git", ["-C", root, "add", "app.ts", "package.json"])
    await exec("git", ["-C", root, "commit", "-m", "base"])
    await writeFile(
      path.join(root, "app.ts"),
      "export const value = 1;\nexport const apiKey = 'abcdefghijklmnop';\n"
    )
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ scripts: { test: "vitest run", typecheck: "tsc --noEmit" } })}\n`
    )
    const service = new ReviewService(root)
    const result = await service.reviewLocal({ kind: "working_tree" })

    expect(result.findings).toHaveLength(1)
    expect(result.checks.map((check) => check.status)).toEqual(["blocked", "blocked"])
    expect(result.limitations).toContain(
      "blocked: 2 selected repository check(s) did not pass in a qualified sandbox."
    )
    const events = await service.store.events(result.runId)
    const logs = (
      await readFile(path.join(service.store.runDir(result.runId), "logs.jsonl"), "utf8")
    )
      .trim()
      .split("\n")

    expect((await service.store.state(result.runId)).finalized).toBe(true)
    expect(logs).toHaveLength(events.length)
    expect(result.coverage.dimensions).toBeGreaterThanOrEqual(8)
  }, 30_000)

  it("reviews a digest-bound Bitbucket PR with title-derived Jira context", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-pr-review-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "test@example.com"])
    await git(root, ["config", "user.name", "Test"])
    await git(root, ["remote", "add", "origin", "git@bitbucket.org:example/service.git"])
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

    await git(root, ["remote", "set-url", "origin", "git@bitbucket.org:other/service.git"])
    await expect(
      service.reviewPullRequest({
        coordinates: "example/service#42",
        hostArtifacts: [bitbucket, jira],
        runId: "wrong-repository"
      })
    ).rejects.toThrow("does not match Bitbucket PR destination")
    await git(root, ["remote", "set-url", "origin", "git@bitbucket.org:example/service.git"])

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

    await expect(
      service.reviewPullRequest({
        coordinates: "example/service#42",
        hostArtifacts: [bitbucket, jira],
        runId: "copilot-jira-blocked"
      })
    ).rejects.toThrow("review --prepare")
    await expect(
      service.reviewPullRequest({
        coordinates: "example/service#42",
        hostArtifacts: [bitbucket, jira].map((artifact, index) => ({
          ...artifact,
          provenance: {
            ...artifact.provenance,
            harness: "opencode" as const,
            invocationId: `opencode-invocation-${index}`
          }
        })),
        runId: "opencode-jira-blocked"
      })
    ).rejects.toThrow("review --prepare")
    const copilotEvents = await service.store.events("copilot-jira-blocked")
    const openCodeEvents = await service.store.events("opencode-jira-blocked")

    expect(copilotEvents.slice(0, 3).map((event) => event.type)).toEqual([
      "bootstrap_planned",
      "jira_title_decided",
      "run_planned"
    ])
    expect(
      (await service.store.state("copilot-jira-blocked")).stages.verify_and_check.outcome
    ).toBe("blocked")
    expect(openCodeEvents.map((event) => event.type)).toEqual(
      copilotEvents.map((event) => event.type)
    )
  }, 30_000)

  it("prepares a local range with explicit Jira host artifacts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-local-jira-review-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "test@example.com"])
    await git(root, ["config", "user.name", "Test"])
    await writeFile(path.join(root, "app.ts"), "export const value = 1;\n")
    await git(root, ["add", "app.ts"])
    await git(root, ["commit", "-m", "base"])
    const base = await git(root, ["rev-parse", "HEAD"])

    await writeFile(path.join(root, "app.ts"), "export const value = 2;\n")
    await git(root, ["add", "app.ts"])
    await git(root, ["commit", "-m", "change"])
    const head = await git(root, ["rev-parse", "HEAD"])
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
                        content: [{ type: "text", text: "The value is updated" }]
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
      {
        harness: "copilot",
        capabilityName: "existing-host-skill",
        invocationId: "local-jira-invocation",
        capturedAt: "2026-08-24T12:00:00.000Z"
      }
    )
    const service = new ReviewService(root)
    const prepared = await service.reviewLocal(
      { kind: "range", range: `${base}...${head}` },
      {
        jiraKeys: ["PROJ-123"],
        hostArtifacts: [jira],
        workerMode: "harness",
        runId: "local-jira"
      }
    )
    const packet = JSON.parse(await readFile(prepared.analysisPacketPath, "utf8")) as {
      jiraIssueKeys: string[]
      jiraCriteria: Array<{ normalizedText: string }>
    }

    expect(packet.jiraIssueKeys).toEqual(["PROJ-123"])
    expect(packet.jiraCriteria.map((criterion) => criterion.normalizedText)).toEqual([
      "The value is updated"
    ])
  }, 30_000)
})
