import { readFile } from "node:fs/promises"
import path from "node:path"
import { ReviewService } from "./orchestrator/orchestrator.js"
import { JsonlRunStore } from "./persistence/jsonl-run-store.js"
import { OperationalLogger } from "./logging/operational-logger.js"
import { renderMarkdown, type ReviewResult } from "./review/renderer.js"
import {
  readBoundedJsonFile,
  readBoundedTextFile,
  readOwnerOnlyJsonFile,
  readOwnerOnlySecretFile,
  writeNewJsonFile,
  writeHostArtifactFile
} from "./sources/host-artifact-file.js"
import { prepareHostArtifact, type HostCapabilityId } from "./sources/host-artifact-preparer.js"
import { runDeterministicEvals } from "./evals/deterministic-evals.js"
import {
  createPublicationExecutionResponse,
  createPublicationPreflightResponse,
  createPublicationIdentityArtifact
} from "./publication/publication-handoff.js"
import {
  assertTrustedPublicationIdentity,
  createPublicationTrustPolicy,
  parsePublicationTrustPolicy
} from "./publication/publication-trust.js"
import {
  assertAutomationIdentity,
  assertAutomationAuthorityReady,
  attachProductionReleaseAuthorization,
  automationPolicyDigest,
  loadExplicitAutomationPolicy,
  loadProtectedBaseAutomationPolicy,
  type TrustedAutomationPolicy
} from "./publication/automation-policy.js"
import {
  loadProductionReleaseAuthorization,
  productionReleaseAuthorizationDigest
} from "./publication/production-release-authorization.js"
import {
  createHostQualificationRequest,
  validateHostQualificationResponse
} from "./qualification/host-qualification.js"
import { QualificationHistory } from "./qualification/qualification-history.js"
import { scanReleaseSecrets } from "./security/secret-scanner.js"
import {
  createReleaseQualificationManifest,
  readDeterministicQualificationManifest,
  writeReleaseQualificationManifest
} from "./qualification/release-qualification.js"

interface Parsed {
  command: string
  positional: string[]
  flags: Map<string, Array<string | true>>
}

const parse = (argv: string[]): Parsed => {
  const [command = "help", ...rest] = argv
  const positional: string[] = []
  const flags = new Map<string, Array<string | true>>()

  const addFlag = (name: string, value: string | true): void => {
    flags.set(name, [...(flags.get(name) ?? []), value])
  }

  for (let index = 0; index < rest.length; index += 1) {
    const item = rest[index]

    if (!item) {
      continue
    }

    if (item.startsWith("--")) {
      const equal = item.indexOf("=")

      if (equal > 0) {
        addFlag(item.slice(2, equal), item.slice(equal + 1))
      } else if (rest[index + 1] && !rest[index + 1]?.startsWith("--")) {
        addFlag(item.slice(2), rest[index + 1] as string)
        index += 1
      } else {
        addFlag(item.slice(2), true)
      }
    } else {
      positional.push(item)
    }
  }

  return { command, positional, flags }
}

const stringFlag = (parsed: Parsed, name: string): string | undefined => {
  const values = parsed.flags.get(name) ?? []

  if (values.length > 1) {
    throw new Error(`--${name} may be supplied only once`)
  }

  const value = values[0]

  return typeof value === "string" ? value : undefined
}

const stringFlags = (parsed: Parsed, name: string): string[] =>
  (parsed.flags.get(name) ?? []).map((value) => {
    if (typeof value !== "string") {
      throw new Error(`--${name} requires a value`)
    }

    return value
  })

const hasAutomationPolicyFlags = (parsed: Parsed): boolean =>
  [
    "automation-policy",
    "automation-policy-digest",
    "automation-policy-base-ref",
    "automation-policy-repo-path",
    "release-authorization",
    "release-authorization-digest"
  ].some((name) => parsed.flags.has(name))

const loadAutomationPolicyFromFlags = async (
  parsed: Parsed,
  cwd: string,
  required: boolean
): Promise<TrustedAutomationPolicy | undefined> => {
  const explicitFile = stringFlag(parsed, "automation-policy")
  const pinnedDigest = stringFlag(parsed, "automation-policy-digest")
  const protectedBaseRef = stringFlag(parsed, "automation-policy-base-ref")
  const protectedBasePolicyPath = stringFlag(parsed, "automation-policy-repo-path")
  const explicit = Boolean(explicitFile)
  const protectedBase = Boolean(protectedBaseRef || protectedBasePolicyPath)
  const any = hasAutomationPolicyFlags(parsed)

  if (!any && !required) {
    return undefined
  }

  if (
    !pinnedDigest ||
    explicit === protectedBase ||
    (protectedBase && (!protectedBaseRef || !protectedBasePolicyPath))
  ) {
    throw new Error(
      "Automation authority requires a separate digest and exactly one complete explicit-path or protected-base policy source"
    )
  }

  let policy = explicit
    ? await loadExplicitAutomationPolicy({
        file: path.resolve(cwd, explicitFile as string),
        repositoryRoot: cwd,
        pinnedDigest
      })
    : await loadProtectedBaseAutomationPolicy({
        repositoryRoot: cwd,
        protectedBaseRef: protectedBaseRef as string,
        policyPath: protectedBasePolicyPath as string,
        pinnedDigest
      })

  await new QualificationHistory(cwd).assertPolicyBinding(policy.qualification)

  const releaseFile = stringFlag(parsed, "release-authorization")
  const releaseDigest = stringFlag(parsed, "release-authorization-digest")

  if (Boolean(releaseFile) !== Boolean(releaseDigest)) {
    throw new Error("Production release authorization requires both its file and separate digest")
  }

  if (releaseFile && releaseDigest) {
    policy = attachProductionReleaseAuthorization(
      policy,
      await loadProductionReleaseAuthorization({
        file: path.resolve(cwd, releaseFile),
        repositoryRoot: cwd,
        pinnedDigest: releaseDigest
      })
    )
  }

  assertAutomationAuthorityReady(policy)

  return policy
}

const usage = (): string => `ev-ultra-review 0.5.0

Usage:
  ev-ultra-review prepare-host-artifact --capability <id> --input <file> --output <file> --harness <copilot|opencode> --capability-name <name> --invocation-id <id> [--captured-at <ISO-8601>]
  ev-ultra-review prepare-publication-trust-policy --input <file> --output <owner-only-file>
  ev-ultra-review prepare-automation-policy --input <file> --output <owner-only-outside-worktree-file>
  ev-ultra-review prepare-production-release-authorization --input <file> --output <owner-only-outside-worktree-file>
  ev-ultra-review prepare-host-qualification --harness <copilot|opencode> --output <file>
  ev-ultra-review submit-host-qualification --request <file> --artifact <credential-free-response-file> --output <report-file>
  ev-ultra-review qualification-status --harness <copilot|opencode> [--json]
  ev-ultra-review check-host-qualification --harness <copilot|opencode> [--require <contract_ready|non_production_live_qualified>]
  ev-ultra-review release-gate --harness <copilot|opencode> --require <contract_ready|non_production_live_qualified> --owner-id <id> [--output <file>] [<automation-policy-source> --automation-policy-digest <sha256>]
  ev-ultra-review prepare-publication-identity --input <file> --output <file> <--trust-policy <file>|<automation-policy-source> --automation-policy-digest <sha256>> --harness <copilot|opencode> --capability-name <name> --invocation-id <id> [--captured-at <ISO-8601>]
  ev-ultra-review prepare-publication-response --input <file> --output <file>
  ev-ultra-review eval
  ev-ultra-review review --working-tree
  ev-ultra-review review --range <base...head>
  ev-ultra-review review --branch <branch> --target <ref>
  ev-ultra-review review <--working-tree|--range <base...head>|--branch <branch> --target <ref>> --jira <KEY> [--jira <KEY> ...] --jira-artifact <file> [--jira-artifact <file> ...] --prepare
  ev-ultra-review review --bitbucket-pr <workspace/repo#id> --bitbucket-artifact <file> [--jira-artifact <file> ...]
  ev-ultra-review review --bitbucket-pr <workspace/repo#id> --bitbucket-artifact <file> [--jira-artifact <file> ...] --prepare [--publish-mode automated <automation-policy-source> --automation-policy-digest <sha256>]
  ev-ultra-review submit-analysis <run-id> --artifact <file>
  ev-ultra-review submit-verification <run-id> --artifact <file>
  ev-ultra-review inspect <run-id> [--json]
  ev-ultra-review audit <run-id>
  ev-ultra-review resume <run-id> [<automation-policy-source> --automation-policy-digest <sha256>]
  ev-ultra-review challenge <run-id> <finding-id> --statement <text> [--actor-id <id>]
  ev-ultra-review refresh-jira <run-id> --jira-artifact <file> [--jira-artifact <file> ...]
  ev-ultra-review publish <run-id> --prepare --bitbucket-artifact <file> --identity-artifact <file> [--correction-finding-id <id>] [--trust-policy <owner-only-file>|--publish-mode automated <automation-policy-source> --automation-policy-digest <sha256> --marker-key-file <owner-only-file>]
  ev-ultra-review approve-publication <run-id> --intent-digest <digest> --marker-key-file <owner-only-file> --user-provenance <id>
  ev-ultra-review submit-publication <run-id> --artifact <file> [<automation-policy-source> --automation-policy-digest <sha256>]

Automation policy source:
  --automation-policy <outside-worktree-file>
  --automation-policy-base-ref <refs/heads/...|refs/remotes/...> --automation-policy-repo-path <path-at-ref>
  Production destinations additionally require --release-authorization <outside-worktree-file> --release-authorization-digest <separate-pin>
`

export const main = async (argv: string[], cwd = process.cwd()): Promise<void> => {
  const parsed = parse(argv)
  const service = new ReviewService(cwd)
  const store = new JsonlRunStore(cwd)

  if (parsed.command === "help" || parsed.flags.has("help")) {
    process.stdout.write(usage())

    return
  }

  if (parsed.command === "eval") {
    const summary = await runDeterministicEvals(cwd)

    process.stdout.write(
      `Deterministic eval passed: ${summary.passed}/${summary.scenarios}; live-model qualification=${summary.liveModelQualification}.\nResults: ${summary.resultDirectory}\n`
    )

    return
  }

  if (parsed.command === "release-gate") {
    const harness = stringFlag(parsed, "harness")
    const required = stringFlag(parsed, "require")
    const ownerId = stringFlag(parsed, "owner-id")
    const output = stringFlag(parsed, "output")

    if (
      !ownerId ||
      !["copilot", "opencode"].includes(harness ?? "") ||
      !["contract_ready", "non_production_live_qualified"].includes(required ?? "")
    ) {
      throw new Error("release-gate requires harness, qualification level, and owner-id")
    }

    const qualification = await new QualificationHistory(cwd).assertCurrent(
      harness as "copilot" | "opencode",
      required as "contract_ready" | "non_production_live_qualified"
    )
    const automationPolicy = hasAutomationPolicyFlags(parsed)
      ? await loadAutomationPolicyFromFlags(parsed, cwd, true)
      : undefined

    if (automationPolicy && automationPolicy.qualification.harness !== harness) {
      throw new Error("Release-gate harness does not match the automation policy")
    }

    const evalSummary = await runDeterministicEvals(cwd)
    const deterministicManifest = await readDeterministicQualificationManifest(
      path.join(evalSummary.resultDirectory, "qualification-manifest.json")
    )
    const releaseSecretScan = await scanReleaseSecrets({
      repositoryRoot: cwd,
      policy: await readBoundedJsonFile("config/secret-scan-policy.json", cwd)
    })

    if (releaseSecretScan.status !== "passed") {
      throw new Error(
        `Release secret scan found ${releaseSecretScan.findings.length} unallowlisted finding(s)`
      )
    }

    const packageManifest = await readBoundedJsonFile("dist/manifest.json", cwd)
    const manifest = createReleaseQualificationManifest({
      ownerId,
      requiredLevel: required as "contract_ready" | "non_production_live_qualified",
      qualification,
      deterministicManifest,
      releaseSecretScan,
      packageManifest,
      ...(automationPolicy ? { automationPolicy } : {})
    })
    const destination = await writeReleaseQualificationManifest(cwd, manifest, output)

    process.stdout.write(
      `Release gate passed: ${manifest.status}\nManifest: ${destination}\nDigest: ${manifest.manifestDigest}\nProduction authorized: no\n`
    )

    return
  }

  if (parsed.command === "prepare-host-artifact") {
    const capability = stringFlag(parsed, "capability")
    const input = stringFlag(parsed, "input")
    const output = stringFlag(parsed, "output")
    const harness = stringFlag(parsed, "harness")
    const capabilityName = stringFlag(parsed, "capability-name")
    const invocationId = stringFlag(parsed, "invocation-id")
    const capturedAt = stringFlag(parsed, "captured-at") ?? new Date().toISOString()

    if (
      !capability ||
      !input ||
      !output ||
      !capabilityName ||
      !invocationId ||
      !["copilot", "opencode"].includes(harness ?? "") ||
      !["scm.bitbucket.pr.read", "tracker.jira.issue.read"].includes(capability)
    ) {
      throw new Error(
        "prepare-host-artifact requires a supported capability, input, output, harness, capability name, and invocation ID"
      )
    }

    const artifact = prepareHostArtifact(
      capability as HostCapabilityId,
      await readBoundedJsonFile(input, cwd),
      {
        harness: harness as "copilot" | "opencode",
        capabilityName,
        invocationId,
        capturedAt
      }
    )
    const destination = await writeHostArtifactFile(output, artifact, cwd)

    process.stdout.write(`Prepared ${artifact.capabilityId} host artifact: ${destination}\n`)

    return
  }

  if (parsed.command === "prepare-publication-trust-policy") {
    const input = stringFlag(parsed, "input")
    const output = stringFlag(parsed, "output")

    if (!input || !output) {
      throw new Error("prepare-publication-trust-policy requires input and output")
    }

    const policy = createPublicationTrustPolicy(
      (await readBoundedJsonFile(input, cwd)) as Parameters<typeof createPublicationTrustPolicy>[0]
    )
    const destination = await writeNewJsonFile(output, policy, cwd)

    process.stdout.write(`Prepared publication trust policy: ${destination}\n`)

    return
  }

  if (parsed.command === "prepare-automation-policy") {
    const input = stringFlag(parsed, "input")
    const output = stringFlag(parsed, "output")

    if (!input || !output) {
      throw new Error("prepare-automation-policy requires input and output")
    }

    const value = await readBoundedJsonFile(input, cwd)
    const digest = automationPolicyDigest(value as Parameters<typeof automationPolicyDigest>[0])
    const destination = await writeNewJsonFile(output, value, cwd)

    process.stdout.write(`Prepared automation policy: ${destination}\nPinned digest: ${digest}\n`)

    return
  }

  if (parsed.command === "prepare-production-release-authorization") {
    const input = stringFlag(parsed, "input")
    const output = stringFlag(parsed, "output")

    if (!input || !output) {
      throw new Error("prepare-production-release-authorization requires input and output")
    }

    const value = await readBoundedJsonFile(input, cwd)
    const digest = productionReleaseAuthorizationDigest(
      value as Parameters<typeof productionReleaseAuthorizationDigest>[0]
    )
    const destination = await writeNewJsonFile(output, value, cwd)

    process.stdout.write(
      `Prepared production release authorization: ${destination}\nPinned digest: ${digest}\n`
    )

    return
  }

  if (parsed.command === "prepare-host-qualification") {
    const harness = stringFlag(parsed, "harness")
    const output = stringFlag(parsed, "output")

    if (!output || !["copilot", "opencode"].includes(harness ?? "")) {
      throw new Error("prepare-host-qualification requires a supported harness and output")
    }

    const request = createHostQualificationRequest(harness as "copilot" | "opencode")
    const destination = await writeNewJsonFile(output, request, cwd)

    process.stdout.write(
      `Prepared host qualification request: ${destination}\nRequest digest: ${request.requestDigest}\n`
    )

    return
  }

  if (parsed.command === "submit-host-qualification") {
    const request = stringFlag(parsed, "request")
    const artifact = stringFlag(parsed, "artifact")
    const output = stringFlag(parsed, "output")

    if (!request || !artifact || !output) {
      throw new Error("submit-host-qualification requires request, artifact, and output")
    }

    const report = validateHostQualificationResponse(
      await readBoundedJsonFile(request, cwd),
      await readBoundedJsonFile(artifact, cwd)
    )
    const destination = await writeNewJsonFile(output, report, cwd)
    const recorded = await new QualificationHistory(cwd).record(report)

    process.stdout.write(
      `Host qualification ${report.status}: ${destination}\nQualification digest: ${report.qualificationDigest}\nHistory: ${recorded.historyPath}\nRequalify after: ${report.requalifyAfter}\nProduction authorization: ${report.liveProductionQualification}\n`
    )

    return
  }

  if (parsed.command === "qualification-status") {
    const harness = stringFlag(parsed, "harness")

    if (!["copilot", "opencode"].includes(harness ?? "")) {
      throw new Error("qualification-status requires a supported harness")
    }

    const status = await new QualificationHistory(cwd).status(harness as "copilot" | "opencode")

    process.stdout.write(
      parsed.flags.has("json")
        ? `${JSON.stringify(status)}\n`
        : status.report
          ? `Host qualification ${status.state}: ${status.report.status}; requalify after ${status.report.requalifyAfter}; production authorization ${status.report.liveProductionQualification}.\n`
          : `Host qualification missing for ${status.harness}; run prepare-host-qualification.\n`
    )

    return
  }

  if (parsed.command === "check-host-qualification") {
    const harness = stringFlag(parsed, "harness")
    const required = stringFlag(parsed, "require") ?? "contract_ready"

    if (
      !["copilot", "opencode"].includes(harness ?? "") ||
      !["contract_ready", "non_production_live_qualified"].includes(required)
    ) {
      throw new Error("check-host-qualification requires a supported harness and level")
    }

    const status = await new QualificationHistory(cwd).assertCurrent(
      harness as "copilot" | "opencode",
      required as "contract_ready" | "non_production_live_qualified"
    )

    process.stdout.write(
      `Host qualification check passed: ${status.report?.status}; lifecycle=${status.state}; requalify after ${status.report?.requalifyAfter}.\n`
    )

    return
  }

  if (parsed.command === "prepare-publication-identity") {
    const input = stringFlag(parsed, "input")
    const output = stringFlag(parsed, "output")
    const harness = stringFlag(parsed, "harness")
    const capabilityName = stringFlag(parsed, "capability-name")
    const invocationId = stringFlag(parsed, "invocation-id")
    const capturedAt = stringFlag(parsed, "captured-at") ?? new Date().toISOString()
    const trustPolicyFile = stringFlag(parsed, "trust-policy")
    const interactive = Boolean(trustPolicyFile)
    const automated = hasAutomationPolicyFlags(parsed)

    if (
      !input ||
      !output ||
      !capabilityName ||
      !invocationId ||
      interactive === automated ||
      !["copilot", "opencode"].includes(harness ?? "")
    ) {
      throw new Error(
        "prepare-publication-identity requires input, output, exactly one complete trust-policy mode, harness, capability name, and invocation ID"
      )
    }

    const raw = await readBoundedJsonFile(input, cwd)
    const provenance = {
      harness: harness as "copilot" | "opencode",
      capabilityName,
      invocationId,
      capturedAt
    }
    let artifact

    if (interactive) {
      const trustPolicy = parsePublicationTrustPolicy(
        await readOwnerOnlyJsonFile(trustPolicyFile as string, cwd)
      )

      artifact = createPublicationIdentityArtifact({
        ...(raw && typeof raw === "object" ? raw : {}),
        schemaVersion: 1,
        kind: "publication_identity",
        provenance,
        trustSource: "interactive_credential_broker",
        trustPolicyDigest: trustPolicy.policyDigest,
        trustArtifactId: trustPolicy.trustArtifactId,
        approvalAuthorityId: trustPolicy.approvalAuthorityId
      } as Parameters<typeof createPublicationIdentityArtifact>[0])
      assertTrustedPublicationIdentity(trustPolicy, artifact)
    } else {
      const policy = await loadAutomationPolicyFromFlags(parsed, cwd, true)

      if (!policy) {
        throw new Error("Automated publication identity requires an automation policy")
      }

      artifact = createPublicationIdentityArtifact({
        ...(raw && typeof raw === "object" ? raw : {}),
        schemaVersion: 1,
        kind: "publication_identity",
        provenance,
        trustSource: "automation_policy_broker",
        trustPolicyDigest: policy.policyDigest,
        trustArtifactId: policy.trustArtifactId,
        approvalAuthorityId: "automation-policy"
      } as Parameters<typeof createPublicationIdentityArtifact>[0])
      assertAutomationIdentity(policy, artifact)
    }

    const destination = await writeNewJsonFile(output, artifact, cwd)

    process.stdout.write(`Prepared publication identity artifact: ${destination}\n`)

    return
  }

  if (parsed.command === "prepare-publication-response") {
    const input = stringFlag(parsed, "input")
    const output = stringFlag(parsed, "output")

    if (!input || !output) {
      throw new Error("prepare-publication-response requires input and output")
    }

    const raw = await readBoundedJsonFile(input, cwd)
    const response =
      raw &&
      typeof raw === "object" &&
      "kind" in raw &&
      raw.kind === "publication_preflight_response"
        ? createPublicationPreflightResponse(raw as never)
        : createPublicationExecutionResponse(raw as never)
    const destination = await writeNewJsonFile(output, response, cwd)

    process.stdout.write(`Prepared publication execution response: ${destination}\n`)

    return
  }

  if (parsed.command === "review") {
    const sources = [
      parsed.flags.has("working-tree"),
      parsed.flags.has("range"),
      parsed.flags.has("branch"),
      parsed.flags.has("bitbucket-pr")
    ].filter(Boolean).length

    if (sources !== 1) {
      throw new Error("review accepts exactly one change source")
    }

    if (parsed.flags.has("bitbucket-pr")) {
      const coordinates = stringFlag(parsed, "bitbucket-pr")
      const bitbucketFiles = stringFlags(parsed, "bitbucket-artifact")
      const jiraFiles = stringFlags(parsed, "jira-artifact")

      if (!coordinates || bitbucketFiles.length !== 1) {
        throw new Error(
          "Bitbucket review requires exactly one --bitbucket-artifact and workspace/repository#id coordinates"
        )
      }

      const publishMode = stringFlag(parsed, "publish-mode")
      let automationPolicy

      if (publishMode && publishMode !== "automated") {
        throw new Error("Review --publish-mode currently accepts only automated")
      }

      if (publishMode === "automated") {
        if (!parsed.flags.has("prepare")) {
          throw new Error(
            "Automated publication review requires --prepare and a complete automation policy authority"
          )
        }

        automationPolicy = await loadAutomationPolicyFromFlags(parsed, cwd, true)
      } else if (hasAutomationPolicyFlags(parsed)) {
        throw new Error("Automation policy flags require --publish-mode automated")
      }

      const hostArtifacts = await Promise.all(
        [...bitbucketFiles, ...jiraFiles].map((file) => readBoundedTextFile(file, cwd))
      )

      if (parsed.flags.has("prepare")) {
        const prepared = await service.reviewPullRequest({
          coordinates,
          hostArtifacts,
          workerMode: "harness",
          ...(automationPolicy ? { automationPolicy } : {})
        })

        process.stdout.write(
          `Analysis packet prepared: ${prepared.analysisPacketPath}\nRun ID: ${prepared.runId}\nPacket digest: ${prepared.packetDigest}\n`
        )

        return
      }

      const result = await service.reviewPullRequest({ coordinates, hostArtifacts })

      process.stdout.write(
        `${renderMarkdown(result)}\nRun artifacts: ${path.join(cwd, ".ev-ultra-review", "runs", result.runId)}\n`
      )

      return
    }

    const jiraKeys = stringFlags(parsed, "jira")
    const jiraFiles = stringFlags(parsed, "jira-artifact")
    const hostArtifacts = await Promise.all(jiraFiles.map((file) => readBoundedTextFile(file, cwd)))
    let source: Parameters<ReviewService["reviewLocal"]>[0]

    if (parsed.flags.has("working-tree")) {
      source = { kind: "working_tree" }
    } else if (stringFlag(parsed, "range")) {
      source = { kind: "range", range: stringFlag(parsed, "range") as string }
    } else {
      const branch = stringFlag(parsed, "branch")
      const target = stringFlag(parsed, "target")

      if (!branch || !target) {
        throw new Error("--branch requires --target")
      }

      source = { kind: "branch", branch, target }
    }

    if (jiraFiles.length && !jiraKeys.length) {
      throw new Error("Local --jira-artifact requires at least one explicit --jira key")
    }

    if (jiraKeys.length && !parsed.flags.has("prepare")) {
      throw new Error("Local Jira review requires --jira-artifact for every key and --prepare")
    }

    if (parsed.flags.has("prepare")) {
      if (!jiraKeys.length || !jiraFiles.length) {
        throw new Error("Local --prepare requires explicit --jira keys and Jira host artifacts")
      }

      const prepared = await service.reviewLocal(source, {
        jiraKeys,
        hostArtifacts,
        workerMode: "harness"
      })

      process.stdout.write(
        `Analysis packet prepared: ${prepared.analysisPacketPath}\nRun ID: ${prepared.runId}\nPacket digest: ${prepared.packetDigest}\n`
      )

      return
    }

    const result: ReviewResult = await service.reviewLocal(source)

    process.stdout.write(
      `${renderMarkdown(result)}\nRun artifacts: ${path.join(cwd, ".ev-ultra-review", "runs", result.runId)}\n`
    )

    return
  }

  const runId = parsed.positional[0]

  if (
    [
      "inspect",
      "audit",
      "resume",
      "challenge",
      "refresh-jira",
      "publish",
      "approve-publication",
      "submit-publication",
      "submit-analysis",
      "submit-verification"
    ].includes(parsed.command) &&
    !runId
  ) {
    throw new Error(`${parsed.command} requires a run ID`)
  }

  if (parsed.command === "submit-analysis") {
    const artifact = stringFlag(parsed, "artifact")

    if (!artifact) {
      throw new Error("submit-analysis requires --artifact")
    }

    const prepared = await service.submitAnalysis(
      runId as string,
      await readBoundedJsonFile(artifact, cwd)
    )

    process.stdout.write(
      `Verification packet prepared: ${prepared.verificationPacketPath}\nRun ID: ${prepared.runId}\nPacket digest: ${prepared.packetDigest}\n`
    )

    return
  }

  if (parsed.command === "submit-verification") {
    const artifact = stringFlag(parsed, "artifact")

    if (!artifact) {
      throw new Error("submit-verification requires --artifact")
    }

    const result = await service.submitVerification(
      runId as string,
      await readBoundedJsonFile(artifact, cwd)
    )

    process.stdout.write(
      `${renderMarkdown(result)}\nRun artifacts: ${path.join(cwd, ".ev-ultra-review", "runs", result.runId)}\n`
    )

    return
  }

  if (parsed.command === "inspect") {
    const state = await store.rebuildState(runId as string)

    process.stdout.write(
      parsed.flags.has("json")
        ? `${JSON.stringify(state)}\n`
        : `${JSON.stringify(state, null, 2)}\n`
    )

    return
  }

  if (parsed.command === "audit") {
    const events = await store.events(runId as string)
    const state = await store.rebuildState(runId as string)
    const metrics = await new OperationalLogger(store.runDir(runId as string)).reconcileMetrics(
      events
    )

    process.stdout.write(
      `Audit passed: ${events.length} hash-chained events; metrics=${metrics.length}; finalized=${state.finalized}; revision=${state.reviewRevision}\n`
    )

    return
  }

  if (parsed.command === "resume") {
    const automationPolicy = await loadAutomationPolicyFromFlags(parsed, cwd, false)
    const recovery = await store.recover(runId as string)
    const state = await store.rebuildState(runId as string)

    if (recovery.recovered) {
      process.stdout.write(
        `Recovered ledger: adopted=${recovery.adoptedEvents}; quarantinedBytes=${recovery.quarantinedBytes}.\n`
      )
    }

    if (state.finalized && state.publication.status === "preflight_validated") {
      const publication = await service.resumePublication(runId as string, automationPolicy)

      process.stdout.write(
        publication.kind === "completed"
          ? "Recovered publication transition; publication is complete.\n"
          : `Recovered publication transition; ${publication.kind} packet: ${publication.packetPath}\nPacket digest: ${publication.packetDigest}\n`
      )

      return
    }

    if (
      state.finalized &&
      ["preflight_requested", "preflight_leased", "execution_requested"].includes(
        state.publication.status
      )
    ) {
      process.stdout.write(
        `Run ${runId} awaits publication capability output in ${store.runDir(runId as string)}\n`
      )

      return
    }

    if (state.finalized) {
      process.stdout.write(`Run ${runId} is already finalized.\n`)

      return
    }

    if (
      state.stages.coverage_and_context.outcome === "succeeded" &&
      state.stages.analyze.outcome === "pending"
    ) {
      process.stdout.write(
        `Run ${runId} awaits analyzer output: ${path.join(store.runDir(runId as string), "analysis-packet.json")}\n`
      )

      return
    }

    if (
      state.stages.analyze.outcome === "succeeded" &&
      state.stages.verify_and_check.outcome === "pending"
    ) {
      process.stdout.write(
        `Run ${runId} awaits verifier output: ${path.join(store.runDir(runId as string), "verification-packet.json")}\n`
      )

      return
    }

    throw new Error(
      `Run ${runId} replayed safely but cannot resume automatically without its qualified harness/runtime provider; no partial stage was treated as complete.`
    )
  }

  if (parsed.command === "challenge") {
    const statement = stringFlag(parsed, "statement")
    const findingId = parsed.positional[1]

    if (!statement || !findingId) {
      throw new Error("challenge requires finding ID and --statement")
    }

    const actorId = stringFlag(parsed, "actor-id") ?? `local-uid:${process.getuid?.() ?? "unknown"}`
    const prepared = await service.challenge(runId as string, findingId, statement, actorId)

    process.stdout.write(
      `Challenge recorded for ${findingId}; fresh verifier packet: ${prepared.verificationPacketPath}\nRun ID: ${prepared.runId}\nPacket digest: ${prepared.packetDigest}\n`
    )

    return
  }

  if (parsed.command === "refresh-jira") {
    const jiraFiles = stringFlags(parsed, "jira-artifact")

    if (!jiraFiles.length) {
      throw new Error("refresh-jira requires at least one --jira-artifact")
    }

    const prepared = await service.refreshJira(
      runId as string,
      await Promise.all(jiraFiles.map((file) => readBoundedTextFile(file, cwd)))
    )

    process.stdout.write(
      `Jira refresh accepted; fresh analysis packet: ${prepared.analysisPacketPath}\nRun ID: ${prepared.runId}\nPacket digest: ${prepared.packetDigest}\n`
    )

    return
  }

  if (parsed.command === "publish") {
    const bitbucketArtifact = stringFlag(parsed, "bitbucket-artifact")
    const identityArtifact = stringFlag(parsed, "identity-artifact")
    const trustPolicy = stringFlag(parsed, "trust-policy")
    const publishMode = stringFlag(parsed, "publish-mode")
    const markerKeyFile = stringFlag(parsed, "marker-key-file")
    const correctionFindingId = stringFlag(parsed, "correction-finding-id")
    const automated = publishMode === "automated"

    if (
      !parsed.flags.has("prepare") ||
      !bitbucketArtifact ||
      !identityArtifact ||
      (automated
        ? !hasAutomationPolicyFlags(parsed) || !markerKeyFile || Boolean(trustPolicy)
        : !trustPolicy || Boolean(hasAutomationPolicyFlags(parsed) || markerKeyFile))
    ) {
      throw new Error(
        "publish requires --prepare, fresh Bitbucket/identity artifacts, and exactly one complete interactive or automated authority mode"
      )
    }

    const authorityPolicy = automated
      ? await loadAutomationPolicyFromFlags(parsed, cwd, true)
      : await readOwnerOnlyJsonFile(trustPolicy as string, cwd)

    if (!authorityPolicy) {
      throw new Error("Publication authority policy could not be loaded")
    }

    const prepared = await service.preparePublication(
      runId as string,
      await readBoundedJsonFile(bitbucketArtifact, cwd),
      await readBoundedJsonFile(identityArtifact, cwd),
      authorityPolicy,
      correctionFindingId ? { correctionFindingId } : {}
    )

    if (automated) {
      const authorized = await service.authorizeAutomatedPublication(
        runId as string,
        prepared.intentDigest,
        await readOwnerOnlySecretFile(markerKeyFile as string, cwd)
      )

      process.stdout.write(
        `Automated publication authorized; read-only preflight packet: ${authorized.packetPath}\nRun ID: ${authorized.runId}\nPacket digest: ${authorized.packetDigest}\n`
      )

      return
    }

    process.stdout.write(
      `Publication preview prepared: ${prepared.intentPath}\nRun ID: ${prepared.runId}\nIntent digest: ${prepared.intentDigest}\n`
    )

    return
  }

  if (parsed.command === "approve-publication") {
    const intentDigest = stringFlag(parsed, "intent-digest")
    const markerKeyFile = stringFlag(parsed, "marker-key-file")
    const userProvenance = stringFlag(parsed, "user-provenance")

    if (!intentDigest || !markerKeyFile || !userProvenance) {
      throw new Error(
        "approve-publication requires --intent-digest, --marker-key-file, and --user-provenance"
      )
    }

    const approved = await service.approvePublication(
      runId as string,
      intentDigest,
      await readOwnerOnlySecretFile(markerKeyFile, cwd),
      userProvenance
    )

    process.stdout.write(
      `Publication execution packet prepared: ${approved.packetPath}\nRun ID: ${approved.runId}\nPacket digest: ${approved.packetDigest}\n`
    )

    return
  }

  if (parsed.command === "submit-publication") {
    const artifact = stringFlag(parsed, "artifact")

    if (!artifact) {
      throw new Error("submit-publication requires --artifact")
    }

    const automationPolicy = await loadAutomationPolicyFromFlags(parsed, cwd, false)

    const submitted = await service.submitPublication(
      runId as string,
      await readBoundedJsonFile(artifact, cwd),
      automationPolicy
    )

    process.stdout.write(
      `Publication ${submitted.state}: ${submitted.resultPath}${submitted.recoveryPacketPath ? `\nNext publication packet: ${submitted.recoveryPacketPath}` : ""}\n`
    )

    return
  }

  if (parsed.command === "show-review") {
    const result = JSON.parse(
      await readFile(path.join(store.runDir(runId as string), "review.json"), "utf8")
    ) as ReviewResult

    process.stdout.write(renderMarkdown(result))

    return
  }

  throw new Error(`Unknown command: ${parsed.command}\n${usage()}`)
}
