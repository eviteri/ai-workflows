import { execFile } from "node:child_process"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"

const execFileAsync = promisify(execFile)

const runSmokeReview = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ev-cli-smoke-"))

  await execFileAsync("git", ["init", root])
  await execFileAsync("git", ["-C", root, "config", "user.email", "smoke@example.com"])
  await execFileAsync("git", ["-C", root, "config", "user.name", "Smoke"])
  await writeFile(path.join(root, "README.txt"), "base\n")
  await execFileAsync("git", ["-C", root, "add", "README.txt"])
  await execFileAsync("git", ["-C", root, "commit", "-m", "base"])
  await writeFile(path.join(root, "README.txt"), "base\nsafe change\n")
  const cli = path.resolve("bin/ev-ultra-review.mjs")
  const result = await execFileAsync(process.execPath, [cli, "review", "--working-tree"], {
    cwd: root,
    maxBuffer: 10_000_000
  })
  const manifest = JSON.parse(await readFile(path.resolve("dist/manifest.json"), "utf8"))

  expect(result.stdout).toContain("No verified findings")
  expect(result.stdout).toContain("Run artifacts:")
  expect(manifest.entrypoints.cli).toBeDefined()
}

describe("ev-ultra-review CLI", () => {
  it("completes a local read-only smoke review", async () => runSmokeReview())

  it("prepares host artifacts and completes a read-only Bitbucket PR review", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-cli-pr-smoke-"))
    const cli = path.resolve("bin/ev-ultra-review.mjs")
    const run = (args) =>
      execFileAsync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 10_000_000
      })
    const git = async (args) =>
      (
        await execFileAsync("git", ["-C", root, ...args], {
          encoding: "utf8"
        })
      ).stdout.trim()

    await execFileAsync("git", ["init", root])
    await git(["config", "user.email", "smoke@example.com"])
    await git(["config", "user.name", "Smoke"])
    await writeFile(path.join(root, "app.ts"), "export const value = 1;\n")
    await git(["add", "app.ts"])
    await git(["commit", "-m", "base"])
    const baseSha = await git(["rev-parse", "HEAD"])

    await writeFile(path.join(root, "app.ts"), "export const value = 2;\n")
    await git(["add", "app.ts"])
    await git(["commit", "-m", "PROJ-123 change"])
    const headSha = await git(["rev-parse", "HEAD"])
    const diff = await git(["diff", "--binary", "--no-ext-diff", `${baseSha}...${headSha}`])
    const bitbucketRaw = "bitbucket.raw.json"
    const jiraRaw = "jira.raw.json"

    await writeFile(
      path.join(root, bitbucketRaw),
      JSON.stringify({
        workspace: "example",
        repository: "service",
        prId: 42,
        title: "PROJ-123 Change value",
        state: "OPEN",
        authorUuid: "author",
        baseSha,
        headSha,
        diff,
        diffstat: [{ path: "app.ts", status: "modified", linesAdded: 1, linesRemoved: 1 }],
        comments: [],
        completeness: { diff: "complete", diffstat: "complete", comments: "complete" }
      })
    )
    await writeFile(
      path.join(root, jiraRaw),
      JSON.stringify({
        id: "10001",
        key: "PROJ-123",
        fields: { description: { type: "doc", content: [] } },
        documentFormat: "adf",
        completeness: "complete"
      })
    )
    const common = [
      "--harness",
      "copilot",
      "--capability-name",
      "existing-host-skill",
      "--invocation-id",
      "invocation-1",
      "--captured-at",
      "2026-08-23T12:00:00.000Z"
    ]

    await run([
      "prepare-host-artifact",
      "--capability",
      "scm.bitbucket.pr.read",
      "--input",
      bitbucketRaw,
      "--output",
      "bitbucket.artifact.json",
      ...common
    ])
    await run([
      "prepare-host-artifact",
      "--capability",
      "tracker.jira.issue.read",
      "--input",
      jiraRaw,
      "--output",
      "jira.artifact.json",
      ...common
    ])
    const prepared = await run([
      "review",
      "--bitbucket-pr",
      "example/service#42",
      "--bitbucket-artifact",
      "bitbucket.artifact.json",
      "--jira-artifact",
      "jira.artifact.json",
      "--prepare"
    ])
    const runId = prepared.stdout.match(/Run ID: (.+)/)?.[1]

    expect(runId).toBeTruthy()
    const runDirectory = path.join(root, ".ev-ultra-review", "runs", runId)
    const analysisPacket = JSON.parse(
      await readFile(path.join(runDirectory, "analysis-packet.json"), "utf8")
    )
    const analysisResponse = {
      schemaVersion: 1,
      kind: "analysis_response",
      runId,
      reviewRevision: 1,
      packetDigest: analysisPacket.packetDigest,
      provenance: {
        harness: "copilot",
        agentRole: "ev-risk-analyzer",
        invocationId: "analysis-1",
        capturedAt: "2026-08-23T12:01:00.000Z"
      },
      evidence: [
        {
          id: analysisPacket.context.files[0].digest,
          kind: "source_context",
          summary: `Accepted immutable content for ${analysisPacket.context.files[0].path}`,
          artifactId: analysisPacket.context.files[0].digest,
          digest: analysisPacket.context.files[0].digest,
          sourceSequence: 1,
          schemaVersion: 1
        }
      ],
      unitResults: analysisPacket.units.map((unit) => ({
        unitId: unit.unitId,
        candidateIds: [],
        evidenceIds: unit.disposition === "inspect" ? [analysisPacket.context.files[0].digest] : [],
        disposition: unit.disposition === "inspect" ? "no_finding" : "not_applicable",
        reason: "Bounded evidence contained no falsifiable defect."
      })),
      dimensionResults: analysisPacket.dimensionPlanItems.map((item) => ({
        planItemId: item.planItemId,
        status: item.applicability === "required" ? "checked" : "not_applicable",
        evidenceIds:
          item.applicability === "required" ? [analysisPacket.context.files[0].digest] : [],
        candidateIds: [],
        reason: "The planned dimension received a terminal disposition."
      })),
      candidates: []
    }

    await writeFile(path.join(root, "analysis-response.json"), JSON.stringify(analysisResponse))
    await run(["submit-analysis", runId, "--artifact", "analysis-response.json"])
    const verificationPacket = JSON.parse(
      await readFile(path.join(runDirectory, "verification-packet.json"), "utf8")
    )
    const verificationResponse = {
      schemaVersion: 1,
      kind: "verification_response",
      runId,
      reviewRevision: 1,
      packetDigest: verificationPacket.packetDigest,
      provenance: {
        harness: "copilot",
        agentRole: "ev-finding-verifier",
        invocationId: "verification-1",
        capturedAt: "2026-08-23T12:02:00.000Z"
      },
      candidateDispositions: [],
      jiraCriterionDispositions: []
    }
    const verificationFile = path.join(root, "verification-response.json")

    await writeFile(verificationFile, JSON.stringify(verificationResponse))
    const result = await run([
      "submit-verification",
      runId,
      "--artifact",
      "verification-response.json"
    ])

    expect(result.stdout).toContain("Bitbucket PR example/service#42")
    expect(result.stdout).toContain("PROJ-123")
    expect(result.stdout).toContain("Run artifacts:")
  })
})
