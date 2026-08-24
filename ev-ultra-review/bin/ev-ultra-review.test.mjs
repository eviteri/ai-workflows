import { execFile } from "node:child_process"
import { Buffer } from "node:buffer"
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import {
  QualificationHistory,
  createHostQualificationRequest,
  validateHostQualificationResponse
} from "../dist/core.js"

const execFileAsync = promisify(execFile)

const recordContractQualification = async (root, leaseProviderId) => {
  const request = createHostQualificationRequest("copilot")
  const response = {
    schemaVersion: 1,
    kind: "host_qualification_response",
    requestDigest: request.requestDigest,
    harness: "copilot",
    capturedAt: new Date().toISOString(),
    coordinatorCapabilityName: "ev-host-qualifier",
    coordinatorInvocationId: "qualification-bootstrap",
    capabilities: request.requiredCapabilities.map((capabilityId, index) => ({
      capabilityId,
      capabilityName: `installed-${capabilityId}`,
      invocationId: `bootstrap-${index}`,
      probeMode: "synthetic_contract",
      status: "passed",
      credentialBoundary: "host_owned",
      artifactId: `artifact-${index}`,
      evidenceDigest: String(index + 1).repeat(64)
    })),
    leaseConformance: {
      providerId: leaseProviderId,
      checks: ["ownership", "mutual_exclusion", "renewal", "release", "stale_fence_rejection"],
      firstFencingTokenDigest: "a".repeat(64),
      secondFencingTokenDigest: "b".repeat(64),
      evidenceArtifactId: "lease-conformance"
    }
  }
  const report = validateHostQualificationResponse(request, response)

  await new QualificationHistory(root).record(report)

  return report
}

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
  it("completes a local read-only smoke review", async () => runSmokeReview(), 30_000)

  it("loads protected-base authority and validates credential-free host qualification", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-cli-qualification-"))
    const policyOutputRoot = await mkdtemp(path.join(os.tmpdir(), "ev-cli-policy-output-"))
    const cli = path.resolve("bin/ev-ultra-review.mjs")
    const run = (args) =>
      execFileAsync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 10_000_000
      })
    const initialQualification = await recordContractQualification(root, "shared-lease")
    const policy = {
      schemaVersion: 1,
      kind: "automation_policy",
      allowedDestinations: [
        { workspace: "example", repository: "service", environment: "non_production" }
      ],
      allowedActions: ["bitbucket.pr.comment.inline.issue"],
      publicationLeaseProviderId: "shared-lease",
      identityBrokerCapabilityName: "credential-broker",
      bitbucketCredentialHandleId: "bitbucket-handle",
      markerKeyHandleId: "marker-handle",
      expectedActorUuid: "review-actor",
      markerKeyId: "active-key",
      acceptedMarkerKeyIds: ["active-key"],
      retiredMarkerKeyIds: [],
      protectedBaseRefs: ["refs/heads/main"],
      trustArtifactId: "protected-policy",
      qualification: {
        harness: "copilot",
        requiredLevel: "contract_ready",
        qualificationDigest: initialQualification.qualificationDigest
      }
    }

    await execFileAsync("git", ["init", "-b", "main", root])
    await execFileAsync("git", ["-C", root, "config", "user.email", "ev@example.test"])
    await execFileAsync("git", ["-C", root, "config", "user.name", "EV Test"])
    await mkdir(path.join(root, "config"))
    await writeFile(path.join(root, "config", "automation.json"), JSON.stringify(policy))
    await execFileAsync("git", ["-C", root, "add", "config/automation.json"])
    await execFileAsync("git", ["-C", root, "commit", "-m", "protected policy"])
    const preparedPolicy = await run([
      "prepare-automation-policy",
      "--input",
      "config/automation.json",
      "--output",
      path.join(policyOutputRoot, "policy.json")
    ])
    const pin = preparedPolicy.stdout.match(/Pinned digest: (.+)/)?.[1]

    expect(pin).toBeTruthy()
    await writeFile(
      path.join(root, "identity.raw.json"),
      JSON.stringify({
        expectedActorUuid: "review-actor",
        markerKeyId: "active-key",
        bitbucketCredentialHandleId: "bitbucket-handle",
        markerKeyHandleId: "marker-handle",
        trustSource: "automation_policy_broker",
        provenanceArtifactId: "broker-proof"
      })
    )
    const identity = await run([
      "prepare-publication-identity",
      "--input",
      "identity.raw.json",
      "--output",
      "identity.json",
      "--automation-policy-base-ref",
      "refs/heads/main",
      "--automation-policy-repo-path",
      "config/automation.json",
      "--automation-policy-digest",
      pin,
      "--harness",
      "copilot",
      "--capability-name",
      "credential-broker",
      "--invocation-id",
      "identity-probe"
    ])

    expect(identity.stdout).toContain("Prepared publication identity")
    await run([
      "prepare-host-qualification",
      "--harness",
      "copilot",
      "--output",
      "qualification-request.json"
    ])
    const request = JSON.parse(
      await readFile(path.join(root, "qualification-request.json"), "utf8")
    )
    const capabilities = request.requiredCapabilities.map((capabilityId, index) => ({
      capabilityId,
      capabilityName: `installed-${capabilityId}`,
      invocationId: `probe-${index}`,
      probeMode: "synthetic_contract",
      status: "passed",
      credentialBoundary: "host_owned",
      artifactId: `artifact-${index}`,
      evidenceDigest: String(index + 1).repeat(64)
    }))

    await writeFile(
      path.join(root, "qualification-response.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "host_qualification_response",
        requestDigest: request.requestDigest,
        harness: "copilot",
        capturedAt: new Date().toISOString(),
        coordinatorCapabilityName: "ev-host-qualifier",
        coordinatorInvocationId: "qualification-1",
        capabilities,
        leaseConformance: {
          providerId: "shared-lease",
          checks: ["ownership", "mutual_exclusion", "renewal", "release", "stale_fence_rejection"],
          firstFencingTokenDigest: "a".repeat(64),
          secondFencingTokenDigest: "b".repeat(64),
          evidenceArtifactId: "lease-conformance"
        }
      })
    )
    const qualified = await run([
      "submit-host-qualification",
      "--request",
      "qualification-request.json",
      "--artifact",
      "qualification-response.json",
      "--output",
      "qualification-report.json"
    ])

    expect(qualified.stdout).toContain("Host qualification contract_ready")
    expect(qualified.stdout).toContain("Production authorization: not_claimed")
    const status = await run(["qualification-status", "--harness", "copilot", "--json"])
    const checked = await run([
      "check-host-qualification",
      "--harness",
      "copilot",
      "--require",
      "contract_ready"
    ])

    expect(JSON.parse(status.stdout)).toMatchObject({
      harness: "copilot",
      state: "current",
      report: { status: "contract_ready" }
    })
    expect(checked.stdout).toContain("check passed")
    await expect(
      run([
        "check-host-qualification",
        "--harness",
        "copilot",
        "--require",
        "non_production_live_qualified"
      ])
    ).rejects.toThrow("requalification is required")
  }, 30_000)

  it("creates a fail-closed digest-bound non-production release manifest", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-cli-release-gate-"))
    const cli = path.resolve("bin/ev-ultra-review.mjs")

    await mkdir(path.join(root, "config"), { recursive: true })
    await mkdir(path.join(root, "dist"), { recursive: true })
    await writeFile(path.join(root, "release.txt"), "credential-free release\n")
    await writeFile(path.join(root, "dist", "manifest.json"), JSON.stringify({ version: "test" }))
    await writeFile(
      path.join(root, "config", "secret-scan-policy.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "secret_scan_policy",
        scannerVersion: "1.1.0",
        maxFileBytes: 100000,
        includePaths: ["release.txt", "dist/manifest.json"],
        excludedDirectoryNames: [],
        excludedFileSuffixes: [],
        allowlist: []
      })
    )
    const qualification = await recordContractQualification(root, "release-lease")
    const result = await execFileAsync(
      process.execPath,
      [
        cli,
        "release-gate",
        "--harness",
        "copilot",
        "--require",
        "contract_ready",
        "--owner-id",
        "release-owner",
        "--output",
        "release-manifest.json"
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 10_000_000 }
    )
    const manifest = JSON.parse(await readFile(path.join(root, "release-manifest.json"), "utf8"))

    expect(result.stdout).toContain("Release gate passed: contract_ready")
    expect(result.stdout).toContain("Production authorized: no")
    expect(manifest).toMatchObject({
      qualificationDigest: qualification.qualificationDigest,
      ownerId: "release-owner",
      productionAuthorized: false,
      liveModelQualification: "not_run"
    })
  }, 30_000)

  it("prepares a local Jira range review through host artifacts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-cli-local-jira-"))
    const cli = path.resolve("bin/ev-ultra-review.mjs")
    const run = (args) =>
      execFileAsync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 10_000_000
      })
    const git = async (args) =>
      (await execFileAsync("git", ["-C", root, ...args], { encoding: "utf8" })).stdout.trim()

    await execFileAsync("git", ["init", root])
    await git(["config", "user.email", "smoke@example.com"])
    await git(["config", "user.name", "Smoke"])
    await writeFile(path.join(root, "app.ts"), "export const value = 1;\n")
    await git(["add", "app.ts"])
    await git(["commit", "-m", "base"])
    const base = await git(["rev-parse", "HEAD"])

    await writeFile(path.join(root, "app.ts"), "export const value = 2;\n")
    await git(["add", "app.ts"])
    await git(["commit", "-m", "head"])
    const head = await git(["rev-parse", "HEAD"])

    await writeFile(
      path.join(root, "jira.raw.json"),
      JSON.stringify({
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
                      { type: "paragraph", content: [{ type: "text", text: "Value is two" }] }
                    ]
                  }
                ]
              }
            ]
          }
        },
        documentFormat: "adf",
        completeness: "complete"
      })
    )
    await run([
      "prepare-host-artifact",
      "--capability",
      "tracker.jira.issue.read",
      "--input",
      "jira.raw.json",
      "--output",
      "jira.artifact.json",
      "--harness",
      "copilot",
      "--capability-name",
      "existing-jira-skill",
      "--invocation-id",
      "local-jira-1",
      "--captured-at",
      "2026-08-24T12:00:00.000Z"
    ])
    const prepared = await run([
      "review",
      "--range",
      `${base}...${head}`,
      "--jira",
      "PROJ-123",
      "--jira-artifact",
      "jira.artifact.json",
      "--prepare"
    ])

    expect(prepared.stdout).toContain("Analysis packet prepared")
  }, 30_000)

  it("completes a Bitbucket PR review and guarded automated publication", async () => {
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
    await git(["remote", "add", "origin", "git@bitbucket.org:example/service.git"])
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
        baseRef: "refs/heads/main",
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
        fields: {
          description: {
            type: "doc",
            content: [
              {
                type: "heading",
                content: [{ type: "text", text: "Acceptance Criteria" }]
              },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [
                      { type: "paragraph", content: [{ type: "text", text: "Value is two" }] }
                    ]
                  }
                ]
              }
            ]
          }
        },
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
    const policyRoot = await mkdtemp(path.join(os.tmpdir(), "ev-automation-policy-"))
    const policyFile = path.join(policyRoot, "policy.json")
    const qualification = await recordContractQualification(root, "qualified-external-lease")

    await writeFile(
      path.join(root, "automation-policy.raw.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "automation_policy",
        allowedDestinations: [
          { workspace: "example", repository: "service", environment: "non_production" }
        ],
        allowedActions: [
          "bitbucket.pr.comment.inline.issue",
          "bitbucket.pr.comment.reply.correction"
        ],
        publicationLeaseProviderId: "qualified-external-lease",
        identityBrokerCapabilityName: "credential-broker",
        bitbucketCredentialHandleId: "existing-bitbucket-skill",
        markerKeyHandleId: "local-marker-key",
        expectedActorUuid: "review-actor",
        markerKeyId: "ev-key-1",
        acceptedMarkerKeyIds: ["ev-key-1", "ev-key-prior"],
        retiredMarkerKeyIds: ["ev-key-retired"],
        protectedBaseRefs: ["refs/heads/main"],
        trustArtifactId: "operator-automation-policy",
        qualification: {
          harness: "copilot",
          requiredLevel: "contract_ready",
          qualificationDigest: qualification.qualificationDigest
        }
      })
    )
    const preparedPolicy = await run([
      "prepare-automation-policy",
      "--input",
      "automation-policy.raw.json",
      "--output",
      policyFile
    ])
    const policyDigest = preparedPolicy.stdout.match(/Pinned digest: (.+)/)?.[1]
    const automationFlags = [
      "--automation-policy",
      policyFile,
      "--automation-policy-digest",
      policyDigest
    ]

    expect(policyDigest).toBeTruthy()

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
      "--prepare",
      "--publish-mode",
      "automated",
      ...automationFlags
    ])
    const runId = prepared.stdout.match(/Run ID: (.+)/)?.[1]

    expect(runId).toBeTruthy()
    const runDirectory = path.join(root, ".ev-ultra-review", "runs", runId)
    const analysisPacket = JSON.parse(
      await readFile(path.join(runDirectory, "analysis-packet.json"), "utf8")
    )
    const sourceEvidenceId = analysisPacket.context.files[0].digest
    const diffEvidenceId = analysisPacket.units[0].evidenceIds[0]
    const candidate = {
      id: "candidate-1",
      title: "Changed value may violate its caller contract",
      location: {
        path: "app.ts",
        side: "new",
        line: 1,
        revision: { kind: "commit", commitSha: headSha }
      },
      claim: "The changed value reaches a caller that expects the previous value.",
      impact: "A caller could observe an incompatible result.",
      affectedPath: ["app.ts", "consumer"],
      proposedSeverity: "minor",
      evidenceIds: [sourceEvidenceId, diffEvidenceId]
    }
    const analysisResponse = {
      schemaVersion: 1,
      kind: "analysis_response",
      runId,
      reviewRevision: 1,
      packetDigest: analysisPacket.packetDigest,
      attemptEpoch: analysisPacket.attemptEpoch,
      fencingToken: analysisPacket.fencingToken,
      provenance: {
        harness: "copilot",
        agentRole: "ev-risk-analyzer",
        invocationId: "analysis-1",
        capturedAt: "2026-08-23T12:01:00.000Z"
      },
      evidence: [
        {
          id: sourceEvidenceId,
          kind: "source_context",
          summary: `Accepted immutable content for ${analysisPacket.context.files[0].path}`,
          artifactId: sourceEvidenceId,
          digest: sourceEvidenceId,
          sourceSequence: 1,
          schemaVersion: 1
        },
        {
          id: diffEvidenceId,
          kind: "diff",
          summary: "The changed line was inspected in the committed diff.",
          artifactId: diffEvidenceId,
          digest: diffEvidenceId,
          sourceSequence: 1,
          schemaVersion: 1,
          location: candidate.location
        }
      ],
      unitResults: analysisPacket.units.map((unit) => ({
        unitId: unit.unitId,
        candidateIds: unit.disposition === "inspect" ? [candidate.id] : [],
        evidenceIds: unit.disposition === "inspect" ? [sourceEvidenceId, diffEvidenceId] : [],
        disposition: unit.disposition === "inspect" ? "candidates_proposed" : "not_applicable",
        reason: "Bounded evidence produced one falsifiable candidate."
      })),
      dimensionResults: analysisPacket.dimensionPlanItems.map((item) => ({
        planItemId: item.planItemId,
        status: item.applicability === "required" ? "checked" : "not_applicable",
        evidenceIds: item.applicability === "required" ? [sourceEvidenceId, diffEvidenceId] : [],
        candidateIds:
          item.applicability === "required" && item.dimensionId === "correctness_resilience"
            ? [candidate.id]
            : [],
        reason: "The planned dimension received a terminal disposition."
      })),
      candidates: [candidate]
    }

    await writeFile(
      path.join(root, "analysis-response.json"),
      JSON.stringify({ ...analysisResponse, unitResults: [] })
    )
    await expect(
      run(["submit-analysis", runId, "--artifact", "analysis-response.json"])
    ).rejects.toMatchObject({ stderr: expect.stringContaining("next action=retry_same_step") })
    const eventsBeforeStaleSubmission = (
      await readFile(path.join(runDirectory, "events.jsonl"), "utf8")
    )
      .trim()
      .split("\n").length

    await writeFile(path.join(root, "analysis-response.json"), JSON.stringify(analysisResponse))
    await expect(
      run(["submit-analysis", runId, "--artifact", "analysis-response.json"])
    ).rejects.toMatchObject({ stderr: expect.stringContaining("Stale worker lease") })
    const eventsAfterStaleSubmission = (
      await readFile(path.join(runDirectory, "events.jsonl"), "utf8")
    )
      .trim()
      .split("\n").length
    const retriedAnalysisPacket = JSON.parse(
      await readFile(path.join(runDirectory, "analysis-packet.json"), "utf8")
    )

    expect(eventsAfterStaleSubmission).toBe(eventsBeforeStaleSubmission)
    await writeFile(
      path.join(root, "analysis-response.json"),
      JSON.stringify({
        ...analysisResponse,
        packetDigest: retriedAnalysisPacket.packetDigest,
        attemptEpoch: retriedAnalysisPacket.attemptEpoch,
        fencingToken: retriedAnalysisPacket.fencingToken
      })
    )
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
      attemptEpoch: verificationPacket.attemptEpoch,
      fencingToken: verificationPacket.fencingToken,
      provenance: {
        harness: "copilot",
        agentRole: "ev-finding-verifier",
        invocationId: "verification-1",
        capturedAt: "2026-08-23T12:02:00.000Z"
      },
      candidateDispositions: [
        {
          candidateId: candidate.id,
          state: "verified",
          validationIds: [sourceEvidenceId, diffEvidenceId],
          attemptedDisproof: "Inspected the changed file and diff for a preventing guard.",
          confidence: "medium",
          remediationDirection: "Preserve the caller contract or update the caller atomically.",
          reason: "The supplied evidence supports the candidate."
        }
      ],
      jiraCriterionDispositions: verificationPacket.jiraCriteria.map((criterion) => ({
        criterionId: criterion.criterionId,
        status: "verified",
        evidenceIds: [sourceEvidenceId],
        reason: "The committed source evidence satisfies the criterion."
      }))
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
    await writeFile(
      path.join(root, "publication-identity.raw.json"),
      JSON.stringify({
        expectedActorUuid: "review-actor",
        markerKeyId: "ev-key-1",
        bitbucketCredentialHandleId: "existing-bitbucket-skill",
        markerKeyHandleId: "local-marker-key",
        trustSource: "automation_policy_broker",
        provenanceArtifactId: "automation-credential-broker-proof"
      })
    )
    await run([
      "prepare-publication-identity",
      "--input",
      "publication-identity.raw.json",
      "--output",
      "publication-identity.json",
      ...automationFlags,
      "--harness",
      "copilot",
      "--capability-name",
      "credential-broker",
      "--invocation-id",
      "identity-1",
      "--captured-at",
      "2026-08-23T12:03:00.000Z"
    ])
    await writeFile(path.join(root, "marker.key"), Buffer.alloc(32, 7))
    await chmod(path.join(root, "marker.key"), 0o600)
    const automatedPublication = await run([
      "publish",
      runId,
      "--prepare",
      "--bitbucket-artifact",
      "bitbucket.artifact.json",
      "--identity-artifact",
      "publication-identity.json",
      "--publish-mode",
      "automated",
      ...automationFlags,
      "--marker-key-file",
      "marker.key"
    ])

    expect(automatedPublication.stdout).toContain("Automated publication authorized")
    const preflightPacket = JSON.parse(
      await readFile(path.join(runDirectory, "publication-preflight-packet.json"), "utf8")
    )
    const capturedAt = new Date().toISOString()
    const acquiredAt = new Date(Date.now() - 1_000).toISOString()
    const expiresAt = new Date(Date.now() + 60_000).toISOString()

    await writeFile(
      path.join(root, "publication-response.raw.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "publication_preflight_response",
        runId,
        reviewRevision: preflightPacket.reviewRevision,
        packetDigest: preflightPacket.packetDigest,
        attemptEpoch: preflightPacket.attemptEpoch,
        fencingToken: preflightPacket.fencingToken,
        provenance: {
          harness: "copilot",
          capabilityName: "existing-bitbucket-skill",
          invocationId: "publication-1",
          capturedAt
        },
        lease: {
          key: `example/service#42@${headSha}`,
          ownerId: "publication-1",
          fencingToken: preflightPacket.fencingToken,
          acquiredAt,
          expiresAt,
          heldThrough: capturedAt,
          providerAttestationArtifactId: "shared-lease-proof"
        },
        freshState: {
          headSha,
          title: "PROJ-123 Change value",
          titleDigest: preflightPacket.titleDigest,
          comments: "complete"
        },
        actionObservations: preflightPacket.actions.map((action) => ({
          publicationKey: action.publicationKey,
          state: "absent"
        }))
      })
    )
    await run([
      "prepare-publication-response",
      "--input",
      "publication-response.raw.json",
      "--output",
      "publication-response.json"
    ])
    const unlockedPublication = await run([
      "submit-publication",
      runId,
      "--artifact",
      "publication-response.json",
      ...automationFlags
    ])

    expect(unlockedPublication.stdout).toContain("Publication partial")
    const executionPacket = JSON.parse(
      await readFile(path.join(runDirectory, "publication-execution-packet.json"), "utf8")
    )

    expect(executionPacket.actions).toHaveLength(1)
    expect(executionPacket.leaseBinding.preflightPacketDigest).toBe(preflightPacket.packetDigest)
    const executionCapturedAt = new Date().toISOString()

    await writeFile(
      path.join(root, "publication-execution.raw.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "publication_execution_response",
        runId,
        reviewRevision: executionPacket.reviewRevision,
        packetDigest: executionPacket.packetDigest,
        attemptEpoch: executionPacket.attemptEpoch,
        fencingToken: executionPacket.fencingToken,
        provenance: {
          harness: "copilot",
          capabilityName: "existing-bitbucket-skill",
          invocationId: "publication-write-1",
          capturedAt: executionCapturedAt
        },
        lease: {
          key: `example/service#42@${headSha}`,
          ownerId: "publication-1",
          fencingToken: executionPacket.fencingToken,
          acquiredAt,
          expiresAt,
          heldThrough: executionCapturedAt,
          providerAttestationArtifactId: "shared-lease-proof"
        },
        freshState: {
          headSha,
          title: "PROJ-123 Change value",
          titleDigest: executionPacket.titleDigest,
          comments: "complete"
        },
        actionResults: executionPacket.actions.map((action) => ({
          publicationKey: action.publicationKey,
          state: "unknown",
          reason: "The remote accepted the request but the response was lost."
        }))
      })
    )
    await run([
      "prepare-publication-response",
      "--input",
      "publication-execution.raw.json",
      "--output",
      "publication-execution.json"
    ])
    const ambiguousPublication = await run([
      "submit-publication",
      runId,
      "--artifact",
      "publication-execution.json",
      ...automationFlags
    ])

    expect(ambiguousPublication.stdout).toContain("Publication partial")
    const recoveryPacket = JSON.parse(
      await readFile(path.join(runDirectory, "publication-preflight-packet.json"), "utf8")
    )

    expect(recoveryPacket.mode).toBe("recovery_scan_only")
    expect(recoveryPacket.fencingToken).not.toBe(preflightPacket.fencingToken)
    const eventsBeforeStalePublication = (
      await readFile(path.join(runDirectory, "events.jsonl"), "utf8")
    )
      .trim()
      .split("\n").length

    await expect(
      run([
        "submit-publication",
        runId,
        "--artifact",
        "publication-execution.json",
        ...automationFlags
      ])
    ).rejects.toBeTruthy()
    const eventsAfterStalePublication = (
      await readFile(path.join(runDirectory, "events.jsonl"), "utf8")
    )
      .trim()
      .split("\n").length

    expect(eventsAfterStalePublication).toBe(eventsBeforeStalePublication)
    const recoveryCapturedAt = new Date().toISOString()

    await writeFile(
      path.join(root, "publication-recovery.raw.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "publication_preflight_response",
        runId,
        reviewRevision: recoveryPacket.reviewRevision,
        packetDigest: recoveryPacket.packetDigest,
        attemptEpoch: recoveryPacket.attemptEpoch,
        fencingToken: recoveryPacket.fencingToken,
        provenance: {
          harness: "copilot",
          capabilityName: "existing-bitbucket-skill",
          invocationId: "publication-recovery-1",
          capturedAt: recoveryCapturedAt
        },
        lease: {
          key: `example/service#42@${headSha}`,
          ownerId: "publication-recovery-1",
          fencingToken: recoveryPacket.fencingToken,
          acquiredAt: new Date(Date.now() - 1_000).toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          heldThrough: recoveryCapturedAt,
          providerAttestationArtifactId: "shared-lease-recovery-proof"
        },
        freshState: {
          headSha,
          title: "PROJ-123 Change value",
          titleDigest: recoveryPacket.titleDigest,
          comments: "complete"
        },
        actionObservations: recoveryPacket.actions.map((action, index) => ({
          publicationKey: action.publicationKey,
          state: "adopted",
          remoteComment: {
            id: String(index + 1),
            actorUuid: "review-actor",
            body: action.transmittedBody
          }
        }))
      })
    )
    await run([
      "prepare-publication-response",
      "--input",
      "publication-recovery.raw.json",
      "--output",
      "publication-recovery.json"
    ])
    const publication = await run([
      "submit-publication",
      runId,
      "--artifact",
      "publication-recovery.json",
      ...automationFlags
    ])

    expect(publication.stdout).toContain("Publication completed")
    const challenge = await run([
      "challenge",
      runId,
      candidate.id,
      "--statement",
      "The consumer accepts both values by design."
    ])

    expect(challenge.stdout).toContain("fresh verifier packet")
    const challengePacket = JSON.parse(
      await readFile(path.join(runDirectory, "verification-packet.json"), "utf8")
    )

    expect(challengePacket.reviewRevision).toBe(2)
    expect(challengePacket.challenge.findingId).toBe(candidate.id)
    await writeFile(
      verificationFile,
      JSON.stringify({
        schemaVersion: 1,
        kind: "verification_response",
        runId,
        reviewRevision: 2,
        packetDigest: challengePacket.packetDigest,
        attemptEpoch: challengePacket.attemptEpoch,
        fencingToken: challengePacket.fencingToken,
        provenance: {
          harness: "copilot",
          agentRole: "ev-finding-verifier",
          invocationId: "verification-2",
          capturedAt: "2026-08-23T12:03:00.000Z"
        },
        candidateDispositions: [
          {
            candidateId: candidate.id,
            state: "verified",
            validationIds: [sourceEvidenceId],
            attemptedDisproof: "Reconsidered the caller contract using the human counterexample.",
            confidence: "high",
            remediationDirection:
              "Document the accepted values and add a focused consumer contract test.",
            reason:
              "Fresh counterevidence narrows the remediation but the compatibility risk remains."
          }
        ],
        jiraCriterionDispositions: challengePacket.jiraCriteria.map((criterion) => ({
          criterionId: criterion.criterionId,
          status: "verified",
          evidenceIds: [sourceEvidenceId],
          reason: "The unchanged criterion remains supported by committed evidence."
        }))
      })
    )
    const revised = await run([
      "submit-verification",
      runId,
      "--artifact",
      "verification-response.json"
    ])

    expect(revised.stdout).toContain(candidate.title)
    const correction = await run([
      "publish",
      runId,
      "--prepare",
      "--bitbucket-artifact",
      "bitbucket.artifact.json",
      "--identity-artifact",
      "publication-identity.json",
      "--correction-finding-id",
      candidate.id,
      "--publish-mode",
      "automated",
      ...automationFlags,
      "--marker-key-file",
      "marker.key"
    ])

    expect(correction.stdout).toContain("Automated publication authorized")
    const correctionPacket = JSON.parse(
      await readFile(path.join(runDirectory, "publication-preflight-packet.json"), "utf8")
    )

    expect(correctionPacket.actions).toMatchObject([
      { kind: "reply_create", parentCommentId: "1", correctionKind: "corrected" }
    ])
    expect(correctionPacket.actions[0].body).toContain("add a focused consumer contract test")
    await writeFile(
      path.join(root, "jira-refreshed.raw.json"),
      JSON.stringify({
        id: "10001",
        key: "PROJ-123",
        fields: {
          description: {
            type: "doc",
            content: [
              {
                type: "heading",
                content: [{ type: "text", text: "Acceptance Criteria" }]
              },
              {
                type: "bulletList",
                content: [
                  {
                    type: "listItem",
                    content: [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: "Value is two and documented" }]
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
      })
    )
    await run([
      "prepare-host-artifact",
      "--capability",
      "tracker.jira.issue.read",
      "--input",
      "jira-refreshed.raw.json",
      "--output",
      "jira-refreshed.artifact.json",
      "--harness",
      "copilot",
      "--capability-name",
      "existing-host-skill",
      "--invocation-id",
      "invocation-refresh",
      "--captured-at",
      "2026-08-23T12:04:00.000Z"
    ])
    const refreshed = await run([
      "refresh-jira",
      runId,
      "--jira-artifact",
      "jira-refreshed.artifact.json"
    ])
    const refreshedPacket = JSON.parse(
      await readFile(path.join(runDirectory, "analysis-packet.json"), "utf8")
    )

    expect(refreshed.stdout).toContain("fresh analysis packet")
    expect(refreshedPacket.reviewRevision).toBe(3)
    expect(refreshedPacket.jiraCriteria[0].normalizedText).toBe("Value is two and documented")
    const eventTypes = (await readFile(path.join(runDirectory, "events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).type)

    expect(eventTypes).toContain("artifact_rejected")
    expect(eventTypes).toContain("feedback_issued")
    expect(eventTypes).toContain("lease_acquired")
    expect(eventTypes).toContain("lease_expired")
    expect(eventTypes).toContain("publication_prepared")
    expect(eventTypes).toContain("automation_policy_loaded")
    expect(eventTypes).toContain("publication_policy_authorized")
    expect(eventTypes).toContain("publication_action_unknown")
    expect(eventTypes).toContain("publication_partial")
    expect(eventTypes).toContain("publication_action_adopted")
    expect(eventTypes).toContain("publication_completed")
    expect(eventTypes).toContain("challenge_received")
    expect(eventTypes).toContain("downstream_invalidated")
    expect(eventTypes).toContain("challenge_dispositioned")
    expect(eventTypes).toContain("downstream_revalidated")
    expect(eventTypes).toContain("jira_refreshed")
  }, 60_000)
})
