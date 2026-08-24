import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { z, type ZodType } from "zod"
import { decideJiraTitle } from "../normalization/jira.js"
import {
  normalizeJiraIssue,
  type AdfNode,
  type NormalizedJiraIssue
} from "../normalization/jira.js"
import { LocalGitSource, type LocalSnapshot, type LocalSource } from "../sources/local-git.js"
import {
  parseBitbucketPrCoordinates,
  validateLocalJiraHostArtifacts,
  validatePullRequestHostArtifacts
} from "../sources/bitbucket-pr.js"
import { verifyBitbucketRepositoryIdentity } from "../sources/repository-identity.js"
import { loadConfig } from "../config.js"
import { parseHostArtifact, type HostArtifact } from "../domain/host-artifact.js"
import type { NewRunEvent } from "../domain/events.js"
import {
  analysisPacketSchema,
  createAnalysisPacket,
  createAnalysisResponse,
  createVerificationPacket,
  createVerificationResponse,
  validateAnalysisResponse,
  validateVerificationResponse,
  verificationPacketSchema,
  type AnalysisResponse,
  type VerificationResponse
} from "../domain/worker-artifact.js"
import { STAGES, type StageId } from "../domain/workflow.js"
import { verifiedFindingSchema } from "../domain/artifacts.js"
import { JsonlRunStore } from "../persistence/jsonl-run-store.js"
import { OperationalLogger } from "../logging/operational-logger.js"
import { canonicalDigest } from "../security/canonical-digest.js"
import { validateOutput } from "../security/redaction.js"
import {
  classifyWorkerValidationFailure,
  FeedbackController,
  type FeedbackEnvelope
} from "./feedback-controller.js"
import { profileRepository } from "../context/repository-profiler.js"
import { selectContext } from "../context/context-selector.js"
import { planCoverage } from "../review/coverage.js"
import { resolveDimensionPlan } from "../review/policies/index.js"
import { analyzeSnapshot } from "../review/candidate-analyzer.js"
import { verifyCandidates } from "../review/finding-verifier.js"
import { renderMarkdown, type ReviewResult } from "../review/renderer.js"
import { planRepositoryChecks, type CheckPlan } from "../checks/check-planner.js"
import {
  runPlannedChecks,
  type ReviewCheckRuntime,
  type ReviewCheckResult
} from "../checks/check-orchestrator.js"

interface PreparedReview {
  title: string
  collectSnapshot: () => ReturnType<LocalGitSource["collect"]>
  sourceLabel: (snapshot: Awaited<ReturnType<LocalGitSource["collect"]>>) => string
  explicitJiraKeys: string[]
  jiraIssues: NormalizedJiraIssue[]
  hostArtifacts: HostArtifact[]
}

export interface PreparedHarnessReview {
  runId: string
  analysisPacketPath: string
  packetDigest: string
}

export interface PreparedHarnessVerification {
  runId: string
  verificationPacketPath: string
  packetDigest: string
}

const parseHostArtifactInput = (value: unknown): HostArtifact => {
  if (typeof value !== "string") {
    return parseHostArtifact(value)
  }

  try {
    return parseHostArtifact(JSON.parse(value))
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("Host artifact is not valid JSON")
    }

    throw error
  }
}

export class ReviewService {
  readonly store: JsonlRunStore

  constructor(
    readonly repositoryRoot: string,
    private readonly git = new LocalGitSource(),
    private readonly checkRuntime?: ReviewCheckRuntime
  ) {
    this.store = new JsonlRunStore(repositoryRoot)
  }

  async reviewLocal(
    source: LocalSource,
    options: {
      runId?: string
      jiraKeys: string[]
      hostArtifacts: unknown[]
      workerMode: "harness"
    }
  ): Promise<PreparedHarnessReview>

  async reviewLocal(
    source: LocalSource,
    options?: {
      runId?: string
      jiraKeys?: string[]
      hostArtifacts?: unknown[]
      workerMode?: "built_in"
    }
  ): Promise<ReviewResult>

  async reviewLocal(
    source: LocalSource,
    options: {
      runId?: string
      jiraKeys?: string[]
      hostArtifacts?: unknown[]
      workerMode?: "built_in" | "harness"
    } = {}
  ): Promise<ReviewResult | PreparedHarnessReview> {
    const jiraKeys = options.jiraKeys ?? []
    const result = await this.review({
      ...(options.runId ? { runId: options.runId } : {}),
      workerMode: options.workerMode ?? "built_in",
      sourcePlan: { kind: "local", source, explicitJiraKeys: jiraKeys },
      prepare: () => {
        const hostArtifacts = (options.hostArtifacts ?? []).map(parseHostArtifactInput)
        const accepted = validateLocalJiraHostArtifacts(jiraKeys, hostArtifacts)
        const jiraIssues = accepted.jira.map((artifact) =>
          normalizeJiraIssue(
            artifact.payload.key,
            artifact.payload.id,
            artifact.payload.fields as Record<string, AdfNode>
          )
        )
        const ambiguous = jiraIssues.filter((issue) => issue.ambiguities.length)

        if (ambiguous.length) {
          throw new Error(
            `Ambiguous Jira acceptance criteria require authoritative refresh: ${ambiguous.map((issue) => issue.issueKey).join(", ")}`
          )
        }

        return {
          title: "",
          collectSnapshot: () => this.git.collect(this.repositoryRoot, source),
          sourceLabel: () =>
            source.kind === "working_tree"
              ? "working tree"
              : source.kind === "range"
                ? source.range
                : `${source.target}...${source.branch}`,
          explicitJiraKeys: jiraKeys,
          jiraIssues,
          hostArtifacts
        }
      }
    })

    return result
  }

  async reviewPullRequest(input: {
    coordinates: string
    hostArtifacts: unknown[]
    runId?: string
    workerMode: "harness"
  }): Promise<PreparedHarnessReview>

  async reviewPullRequest(input: {
    coordinates: string
    hostArtifacts: unknown[]
    runId?: string
    workerMode?: "built_in"
  }): Promise<ReviewResult>

  async reviewPullRequest(input: {
    coordinates: string
    hostArtifacts: unknown[]
    runId?: string
    workerMode?: "built_in" | "harness"
  }): Promise<ReviewResult | PreparedHarnessReview> {
    const coordinates = parseBitbucketPrCoordinates(input.coordinates)

    return this.review({
      ...(input.runId ? { runId: input.runId } : {}),
      workerMode: input.workerMode ?? "built_in",
      sourcePlan: { kind: "bitbucket_pr", coordinates },
      prepare: () => {
        const hostArtifacts = input.hostArtifacts.map(parseHostArtifactInput)
        const accepted = validatePullRequestHostArtifacts(coordinates, hostArtifacts)
        const jiraIssues = accepted.jira.map((artifact) =>
          normalizeJiraIssue(
            artifact.payload.key,
            artifact.payload.id,
            artifact.payload.fields as Record<string, AdfNode>
          )
        )
        const ambiguous = jiraIssues.filter((issue) => issue.ambiguities.length)

        if (ambiguous.length) {
          throw new Error(
            `Ambiguous Jira acceptance criteria require authoritative refresh: ${ambiguous.map((issue) => issue.issueKey).join(", ")}`
          )
        }

        const pr = accepted.bitbucket.payload
        const source: LocalSource = { kind: "range", range: `${pr.baseSha}...${pr.headSha}` }

        return {
          title: pr.title,
          collectSnapshot: async () => {
            const repositoryIdentity = await verifyBitbucketRepositoryIdentity(
              this.repositoryRoot,
              coordinates
            )
            const snapshot = await this.git.collect(this.repositoryRoot, source)
            const repositoryIdentityAfter = await verifyBitbucketRepositoryIdentity(
              this.repositoryRoot,
              coordinates
            )
            const expectedPaths = pr.diffstat.map((item) => item.path).sort()
            const actualPaths = [...snapshot.changedPaths].sort()

            if (
              snapshot.repositoryRoot !== repositoryIdentity.repositoryRoot ||
              JSON.stringify(repositoryIdentityAfter) !== JSON.stringify(repositoryIdentity)
            ) {
              throw new Error(
                "Verified Bitbucket repository identity changed during PR acquisition"
              )
            }

            if (snapshot.baseSha !== pr.baseSha || snapshot.headSha !== pr.headSha) {
              throw new Error("Local Git commits do not match the Bitbucket PR snapshot")
            }

            if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
              throw new Error("Local Git changed paths do not match complete Bitbucket diffstat")
            }

            return {
              ...snapshot,
              repositoryIdentity,
              scopeDigest: canonicalDigest.json(
                "ev.pr-scope.v2",
                {
                  localScopeDigest: snapshot.scopeDigest,
                  repositoryIdentity,
                  bitbucketSnapshotDigest: pr.snapshotDigest,
                  jiraArtifactDigests: jiraIssues.map((issue) => issue.artifactDigest)
                },
                "ev.scope.v1"
              )
            }
          },
          sourceLabel: () =>
            `Bitbucket PR ${coordinates.workspace}/${coordinates.repository}#${coordinates.prId}`,
          explicitJiraKeys: [],
          jiraIssues,
          hostArtifacts
        }
      }
    })
  }

  async submitAnalysis(runId: string, value: unknown): Promise<PreparedHarnessVerification> {
    const state = await this.store.state(runId)

    if (
      state.stages.coverage_and_context.outcome !== "succeeded" ||
      state.stages.analyze.outcome !== "pending"
    ) {
      throw new Error("Analysis submission requires completed coverage and a pending analyze stage")
    }

    const packet = await this.invocationPacket(runId, "analyze", analysisPacketSchema)

    this.assertCurrentWorkerLease(packet, value)
    const attempt = await this.workerAttempt(runId, "analyze")
    let response: AnalysisResponse

    try {
      response = validateAnalysisResponse(packet, createAnalysisResponse(value))
      const outputErrors = validateOutput(JSON.stringify(response))

      if (outputErrors.length) {
        throw new Error(`Analysis response output safety failed: ${outputErrors.join(",")}`)
      }

      if (response.dimensionResults.some((item) => item.status === "blocked")) {
        throw new Error("Analysis response contains blocked required dimensions")
      }
    } catch (error) {
      const feedback = await this.rejectWorkerSubmission({
        runId,
        stepId: "analyze",
        subcheckId: "ev-risk-analyzer",
        role: "risk_analyzer",
        packetDigest: packet.packetDigest,
        output: value,
        error
      })

      throw new Error(
        `Analysis response rejected: ${feedback.violatedInvariantIds.join(", ")}; next action=${feedback.allowedNextAction}; feedback=${path.join(this.store.runDir(runId), "analysis-feedback.json")}`
      )
    }

    const append = this.appender(runId, state.reviewRevision)
    const responseArtifact = await this.store.putArtifact(runId, "analysis-response", response)

    await append({
      type: "model_invocation_completed",
      stepId: "analyze",
      subcheckId: "ev-risk-analyzer",
      attempt,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [responseArtifact.artifactId],
      payloadArtifactId: responseArtifact.artifactId,
      payloadDigest: responseArtifact.digest
    })
    const completedPacketArtifact = await this.store.putArtifact(runId, "analysis-packet", packet)

    await append({
      type: "lease_expired",
      stepId: "analyze",
      subcheckId: "ev-risk-analyzer",
      attempt,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [completedPacketArtifact.artifactId],
      payloadArtifactId: completedPacketArtifact.artifactId,
      payloadDigest: completedPacketArtifact.digest
    })
    await this.stage(
      runId,
      append,
      "analyze",
      {
        responseArtifactId: responseArtifact.artifactId,
        analysis: {
          candidates: response.candidates,
          evidence: response.evidence,
          unitResults: response.unitResults
        },
        dimensionResults: response.dimensionResults
      },
      attempt
    )
    const verificationPacket = createVerificationPacket({
      schemaVersion: 1,
      kind: "verification_packet",
      runId,
      reviewRevision: state.reviewRevision,
      harness: packet.harness,
      scopeDigest: packet.scopeDigest,
      attemptEpoch: 1,
      fencingToken: randomUUID(),
      analysisResponseDigest: response.responseDigest,
      analysisInvocationId: response.provenance.invocationId,
      coverage: {
        total: packet.units.length,
        inspected: packet.units.filter((item) => item.disposition === "inspect").length,
        excluded: packet.units.filter((item) => item.disposition === "exclude").length,
        unsupported: packet.units.filter((item) => item.disposition === "unsupported").length,
        dimensions: packet.dimensionPlanItems.length
      },
      jiraIssueKeys: packet.jiraIssueKeys,
      candidates: response.candidates,
      evidence: response.evidence,
      jiraCriteria: packet.jiraCriteria
    })
    const packetArtifact = await this.store.putArtifact(
      runId,
      "verification-packet",
      verificationPacket
    )

    await append({
      type: "lease_acquired",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt: 1,
      attemptEpoch: verificationPacket.attemptEpoch,
      artifactIds: [packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    await append({
      type: "model_invocation_started",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt: 1,
      attemptEpoch: verificationPacket.attemptEpoch,
      artifactIds: [packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    const verificationPacketPath = await this.store.writeRunFile(
      runId,
      "verification-packet.json",
      `${JSON.stringify(verificationPacket, null, 2)}\n`
    )

    return {
      runId,
      verificationPacketPath,
      packetDigest: verificationPacket.packetDigest
    }
  }

  async challenge(
    runId: string,
    findingId: string,
    statement: string,
    actorId: string
  ): Promise<PreparedHarnessVerification> {
    const state = await this.store.state(runId)

    if (!state.finalized || state.stale || state.cancelled) {
      throw new Error("A challenge requires the fresh latest finalized review")
    }

    if (!statement.trim() || statement.length > 10_000) {
      throw new Error("Challenge statement must contain 1 to 10000 characters")
    }

    const result = JSON.parse(
      await readFile(path.join(this.store.runDir(runId), "review.json"), "utf8")
    ) as ReviewResult

    if (!result.findings.some((finding) => finding.id === findingId)) {
      throw new Error(`Finding ${findingId} does not exist in the finalized review`)
    }

    const priorPacket = await this.invocationPacket(
      runId,
      "verify_and_check",
      verificationPacketSchema
    )
    const challengeId = randomUUID()
    const statementDigest = canonicalDigest.json("ev.challenge-statement.v1", statement)
    const authorization = await this.store.putArtifact(runId, "human-authorization", {
      actorKind: "human",
      actorId,
      channel: "cli",
      action: "challenge",
      runId,
      findingId,
      issuedAt: new Date().toISOString()
    })
    const challengeArtifact = await this.store.putArtifact(runId, "challenge", {
      challengeId,
      findingId,
      reviewRevisionFrom: state.reviewRevision,
      actorKind: "human",
      actorId,
      channel: "cli",
      humanAuthorizationArtifactId: authorization.artifactId,
      statement,
      statementDigest,
      receivedAt: new Date().toISOString()
    })
    const oldAppend = this.appender(runId, state.reviewRevision)

    await oldAppend({
      type: "challenge_received",
      stepId: "challenge",
      subcheckId: findingId,
      attempt: 1,
      artifactIds: [authorization.artifactId, challengeArtifact.artifactId],
      payloadArtifactId: challengeArtifact.artifactId,
      payloadDigest: challengeArtifact.digest
    })
    const revisedState = await this.store.state(runId)
    const invalidation = await this.store.putArtifact(runId, "dependency-invalidation", {
      challengeId,
      findingId,
      reviewRevisionFrom: state.reviewRevision,
      reviewRevisionTo: revisedState.reviewRevision,
      invalidatedStages: ["verify_and_check", "reconcile", "render_and_quality", "finalize"],
      priorReviewDigest: result.reviewDigest
    })
    const append = this.appender(runId, revisedState.reviewRevision)

    await append({
      type: "downstream_invalidated",
      stepId: "challenge",
      subcheckId: findingId,
      attempt: 1,
      artifactIds: [invalidation.artifactId],
      payloadArtifactId: invalidation.artifactId,
      payloadDigest: invalidation.digest
    })
    const packet = createVerificationPacket({
      schemaVersion: 1,
      kind: "verification_packet",
      runId,
      reviewRevision: revisedState.reviewRevision,
      harness: priorPacket.harness,
      scopeDigest: priorPacket.scopeDigest,
      attemptEpoch: 1,
      fencingToken: randomUUID(),
      analysisResponseDigest: priorPacket.analysisResponseDigest,
      analysisInvocationId: priorPacket.analysisInvocationId,
      coverage: priorPacket.coverage,
      jiraIssueKeys: priorPacket.jiraIssueKeys,
      candidates: priorPacket.candidates,
      evidence: priorPacket.evidence,
      jiraCriteria: priorPacket.jiraCriteria,
      challenge: {
        challengeId,
        findingId,
        priorReviewRevision: state.reviewRevision,
        priorReviewDigest: result.reviewDigest,
        statement,
        statementDigest
      }
    })
    const packetArtifact = await this.store.putArtifact(runId, "verification-packet", packet)

    await append({
      type: "lease_acquired",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt: 1,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    await append({
      type: "model_invocation_started",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt: 1,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [challengeArtifact.artifactId, packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    const verificationPacketPath = await this.store.writeRunFile(
      runId,
      "verification-packet.json",
      `${JSON.stringify(packet, null, 2)}\n`
    )

    return { runId, verificationPacketPath, packetDigest: packet.packetDigest }
  }

  async refreshJira(runId: string, values: unknown[]): Promise<PreparedHarnessReview> {
    const state = await this.store.state(runId)
    const priorPacket = await this.invocationPacket(runId, "analyze", analysisPacketSchema)
    const artifacts = values.map(parseHostArtifactInput)

    if (
      artifacts.length !== priorPacket.jiraIssueKeys.length ||
      artifacts.some(
        (artifact) =>
          artifact.capabilityId !== "tracker.jira.issue.read" ||
          artifact.provenance.harness !== priorPacket.harness
      )
    ) {
      throw new Error("Jira refresh requires one same-harness Jira artifact per required issue")
    }

    const keys = artifacts.map((artifact) =>
      artifact.capabilityId === "tracker.jira.issue.read" ? artifact.payload.key : ""
    )

    if (
      new Set(keys).size !== keys.length ||
      [...keys].sort().join("\0") !== [...priorPacket.jiraIssueKeys].sort().join("\0")
    ) {
      throw new Error("Jira refresh issue-key completeness mismatch")
    }

    const jiraIssues = artifacts.map((artifact) => {
      if (artifact.capabilityId !== "tracker.jira.issue.read") {
        throw new Error("Jira refresh rejected a non-Jira host artifact")
      }

      return normalizeJiraIssue(
        artifact.payload.key,
        artifact.payload.id,
        artifact.payload.fields as Record<string, AdfNode>
      )
    })

    if (jiraIssues.some((issue) => issue.ambiguities.length)) {
      throw new Error("Refreshed Jira content still contains ambiguous acceptance criteria")
    }

    const committedEvents = await this.store.events(runId)
    const issueArtifactIds: string[] = []

    for (const event of committedEvents) {
      if (
        !event.payloadArtifactId ||
        (event.type !== "run_planned" && event.type !== "jira_refreshed")
      ) {
        continue
      }

      const container = await this.store.getArtifact<Record<string, unknown>>(
        runId,
        event.payloadArtifactId
      )
      const ids =
        event.type === "run_planned"
          ? container.value.jiraIssueArtifactIds
          : container.value.issueArtifactIds

      if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) {
        issueArtifactIds.push(...ids)
      }
    }

    const committedArtifacts = await Promise.all(
      [...new Set(issueArtifactIds)].map((artifactId) => this.store.getArtifact(runId, artifactId))
    )
    const priorIssueByKey = new Map<string, NormalizedJiraIssue>()

    for (const artifact of committedArtifacts) {
      if (artifact.kind !== "jira-issue") {
        continue
      }

      const issue = artifact.value as NormalizedJiraIssue

      if (priorPacket.jiraIssueKeys.includes(issue.issueKey)) {
        priorIssueByKey.set(issue.issueKey, issue)
      }
    }

    if (
      priorIssueByKey.size !== priorPacket.jiraIssueKeys.length ||
      jiraIssues.every(
        (issue) => priorIssueByKey.get(issue.issueKey)?.artifactDigest === issue.artifactDigest
      )
    ) {
      throw new Error("Jira refresh requires an authoritative issue-content change")
    }

    const preflight = await this.stageValue(
      runId,
      "preflight_scope",
      z.looseObject({
        scopeDigest: z.string().length(64),
        headSha: z.string().min(7),
        baseSha: z.string().min(7).optional(),
        source: z.unknown()
      })
    )
    const acquired = await this.stageValue(
      runId,
      "acquire_and_profile",
      z.looseObject({
        snapshot: z.custom<LocalSnapshot>(
          (value) =>
            Boolean(value) &&
            typeof value === "object" &&
            typeof (value as { scopeDigest?: unknown }).scopeDigest === "string"
        )
      })
    )
    const newScopeDigest = canonicalDigest.json(
      "ev.jira-refresh-scope.v1",
      {
        priorScopeDigest: priorPacket.scopeDigest,
        priorJiraCriterionDigests: priorPacket.jiraCriteria.map(
          (criterion) => criterion.criterionDigest
        ),
        refreshedIssueDigests: jiraIssues.map((issue) => issue.artifactDigest),
        reviewRevision: state.reviewRevision + 1
      },
      "ev.scope.v1"
    )
    const hostRecords = await Promise.all(
      artifacts.map((artifact) => this.store.putArtifact(runId, "host-artifact", artifact))
    )
    const issueRecords = await Promise.all(
      jiraIssues.map((issue) => this.store.putArtifact(runId, "jira-issue", issue))
    )
    const refreshArtifact = await this.store.putArtifact(runId, "jira-refresh", {
      reviewRevisionFrom: state.reviewRevision,
      reviewRevisionTo: state.reviewRevision + 1,
      issueKeys: priorPacket.jiraIssueKeys,
      oldIssueDigests: priorPacket.jiraIssueKeys.map(
        (issueKey) => priorIssueByKey.get(issueKey)?.artifactDigest
      ),
      oldCriterionDigests: priorPacket.jiraCriteria.map((criterion) => criterion.criterionDigest),
      newIssueDigests: jiraIssues.map((issue) => issue.artifactDigest),
      newCriterionDigests: jiraIssues.flatMap((issue) =>
        issue.criteria.map((criterion) => criterion.criterionDigest)
      ),
      hostArtifactIds: hostRecords.map((artifact) => artifact.artifactId),
      issueArtifactIds: issueRecords.map((artifact) => artifact.artifactId),
      newScopeDigest
    })
    const oldAppend = this.appender(runId, state.reviewRevision)

    await oldAppend({
      type: "jira_refreshed",
      stepId: "refresh-jira",
      attempt: 1,
      artifactIds: [refreshArtifact.artifactId],
      payloadArtifactId: refreshArtifact.artifactId,
      payloadDigest: refreshArtifact.digest
    })
    const revisedState = await this.store.state(runId)
    const append = this.appender(runId, revisedState.reviewRevision)

    await append({
      type: "downstream_invalidated",
      stepId: "refresh-jira",
      attempt: 1,
      artifactIds: [refreshArtifact.artifactId],
      payloadArtifactId: refreshArtifact.artifactId,
      payloadDigest: refreshArtifact.digest
    })
    await this.stage(runId, append, "preflight_scope", {
      ...preflight,
      scopeDigest: newScopeDigest
    })
    const snapshot: LocalSnapshot = { ...acquired.snapshot, scopeDigest: newScopeDigest }
    const profile = profileRepository(snapshot)

    await this.stage(runId, append, "acquire_and_profile", {
      ...acquired,
      snapshot,
      profile,
      hostArtifactIds: hostRecords.map((artifact) => artifact.artifactId),
      jira: {
        applicability: "required",
        keys: priorPacket.jiraIssueKeys,
        status: "accepted",
        artifactIds: issueRecords.map((artifact) => artifact.artifactId),
        refreshArtifactId: refreshArtifact.artifactId
      }
    })
    const coverage = planCoverage(snapshot)
    const dimensionPlan = resolveDimensionPlan(coverage.units, profile)

    await this.stage(runId, append, "coverage_and_context", {
      coverage,
      dimensionPlan,
      context: snapshot.files.map((file) => ({ path: file.path, digest: file.digest })),
      jiraRefreshArtifactId: refreshArtifact.artifactId
    })
    const packet = createAnalysisPacket({
      schemaVersion: 1,
      kind: "analysis_packet",
      runId,
      reviewRevision: revisedState.reviewRevision,
      harness: priorPacket.harness,
      scopeDigest: newScopeDigest,
      attemptEpoch: 1,
      fencingToken: randomUUID(),
      committedThroughSequence: (await this.store.state(runId)).lastSequence,
      coveragePlanDigest: coverage.planDigest,
      dimensionPlanDigest: dimensionPlan.planDigest,
      context: priorPacket.context,
      units: coverage.units.map((unit) => ({
        unitId: unit.unitId,
        path: unit.path,
        disposition: unit.disposition,
        evidenceIds: unit.evidenceIds
      })),
      dimensionPlanItems: dimensionPlan.items,
      jiraIssueKeys: priorPacket.jiraIssueKeys,
      jiraCriteria: jiraIssues.flatMap((issue) =>
        issue.criteria.map((criterion) => ({
          issueKey: issue.issueKey,
          criterionId: criterion.criterionId,
          criterionDigest: criterion.criterionDigest,
          normalizedText: criterion.normalizedText,
          adfJsonPointer: criterion.adfJsonPointer
        }))
      )
    })
    const packetArtifact = await this.store.putArtifact(runId, "analysis-packet", packet)

    await append({
      type: "lease_acquired",
      stepId: "analyze",
      subcheckId: "ev-risk-analyzer",
      attempt: 1,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    await append({
      type: "model_invocation_started",
      stepId: "analyze",
      subcheckId: "ev-risk-analyzer",
      attempt: 1,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [refreshArtifact.artifactId, packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    const analysisPacketPath = await this.store.writeRunFile(
      runId,
      "analysis-packet.json",
      `${JSON.stringify(packet, null, 2)}\n`
    )

    return { runId, analysisPacketPath, packetDigest: packet.packetDigest }
  }

  async submitVerification(runId: string, value: unknown): Promise<ReviewResult> {
    const state = await this.store.state(runId)

    if (
      state.stages.analyze.outcome !== "succeeded" ||
      state.stages.verify_and_check.outcome !== "pending"
    ) {
      throw new Error("Verification submission requires completed analysis and a pending verifier")
    }

    const packet = await this.invocationPacket(runId, "verify_and_check", verificationPacketSchema)

    this.assertCurrentWorkerLease(packet, value)
    const attempt = await this.workerAttempt(runId, "verify_and_check")
    let response: VerificationResponse

    try {
      response = validateVerificationResponse(packet, createVerificationResponse(value))
      const outputErrors = validateOutput(JSON.stringify(response))

      if (outputErrors.length) {
        throw new Error(`Verification response output safety failed: ${outputErrors.join(",")}`)
      }
    } catch (error) {
      const feedback = await this.rejectWorkerSubmission({
        runId,
        stepId: "verify_and_check",
        subcheckId: "ev-finding-verifier",
        role: "finding_verifier",
        packetDigest: packet.packetDigest,
        output: value,
        error
      })

      throw new Error(
        `Verification response rejected: ${feedback.violatedInvariantIds.join(", ")}; next action=${feedback.allowedNextAction}; feedback=${path.join(this.store.runDir(runId), "verification-feedback.json")}`
      )
    }

    const append = this.appender(runId, state.reviewRevision)
    const responseArtifact = await this.store.putArtifact(runId, "verification-response", response)
    const findings = response.candidateDispositions.flatMap((disposition) => {
      if (disposition.state !== "verified") {
        return []
      }

      const candidate = packet.candidates.find((item) => item.id === disposition.candidateId)

      if (!candidate) {
        throw new Error("Verified disposition references a missing candidate")
      }

      return [
        verifiedFindingSchema.parse({
          ...candidate,
          proposedSeverity: disposition.finalSeverity ?? candidate.proposedSeverity,
          status: "verified",
          validationIds: disposition.validationIds,
          attemptedDisproof: disposition.attemptedDisproof,
          confidence: disposition.confidence,
          remediationDirection: disposition.remediationDirection,
          blocking: false
        })
      ]
    })

    await append({
      type: "model_invocation_completed",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [responseArtifact.artifactId],
      payloadArtifactId: responseArtifact.artifactId,
      payloadDigest: responseArtifact.digest
    })
    const completedPacketArtifact = await this.store.putArtifact(
      runId,
      "verification-packet",
      packet
    )

    await append({
      type: "lease_expired",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [completedPacketArtifact.artifactId],
      payloadArtifactId: completedPacketArtifact.artifactId,
      payloadDigest: completedPacketArtifact.digest
    })

    if (packet.challenge) {
      const challenged = response.candidateDispositions.find(
        (item) => item.candidateId === packet.challenge?.findingId
      )
      const dispositionArtifact = await this.store.putArtifact(runId, "challenge-disposition", {
        challengeId: packet.challenge.challengeId,
        findingId: packet.challenge.findingId,
        reviewRevision: packet.reviewRevision,
        state:
          challenged?.state === "verified"
            ? challenged.finalSeverity &&
              challenged.finalSeverity !==
                packet.candidates.find((item) => item.id === challenged.candidateId)
                  ?.proposedSeverity
              ? "downgraded"
              : "confirmed"
            : challenged?.state === "dismissed"
              ? "withdrawn"
              : "needs_information",
        reason: challenged?.reason ?? "Verifier omitted a usable challenge disposition.",
        validationIds: challenged?.validationIds ?? [],
        attemptedDisproof: challenged?.attemptedDisproof ?? "No fresh disproof was recorded."
      })

      await append({
        type: "challenge_dispositioned",
        stepId: "verify_and_check",
        subcheckId: packet.challenge.findingId,
        attempt,
        artifactIds: [dispositionArtifact.artifactId],
        payloadArtifactId: dispositionArtifact.artifactId,
        payloadDigest: dispositionArtifact.digest
      })
    }

    const unresolvedCandidateIds = response.candidateDispositions
      .filter((item) => item.state === "needs_information")
      .map((item) => item.candidateId)
    const unresolvedCriterionIds = response.jiraCriterionDispositions
      .filter((item) => item.status !== "verified")
      .map((item) => item.criterionId)

    if (unresolvedCandidateIds.length || unresolvedCriterionIds.length) {
      const blocker = await this.store.putArtifact(runId, "verification-blocker", {
        responseArtifactId: responseArtifact.artifactId,
        unresolvedCandidateIds,
        unresolvedCriterionIds,
        reason:
          "Every candidate and mandatory Jira criterion requires an evidence-backed terminal resolution."
      })

      await append({
        type: "step_started",
        stepId: "verify_and_check",
        subcheckId: "ev-finding-verifier",
        attempt,
        artifactIds: [],
        payloadDigest: canonicalDigest.json("ev.step-start.v1", {
          stageId: "verify_and_check",
          attempt
        })
      })
      await append({
        type: "step_blocked",
        stepId: "verify_and_check",
        subcheckId: "ev-finding-verifier",
        attempt,
        artifactIds: [blocker.artifactId],
        payloadArtifactId: blocker.artifactId,
        payloadDigest: blocker.digest,
        validationErrors: [
          ...(unresolvedCandidateIds.length ? ["verification.unresolved_candidates"] : []),
          ...(unresolvedCriterionIds.length ? ["verification.unresolved_jira_criteria"] : [])
        ]
      })
      throw new Error(
        `Verification blocked: unresolved candidates=${unresolvedCandidateIds.length}; unresolved Jira criteria=${unresolvedCriterionIds.length}`
      )
    }

    const acquired = await this.stageValue(
      runId,
      "acquire_and_profile",
      z.looseObject({ snapshot: z.custom<LocalSnapshot>() })
    )
    const covered = await this.stageValue(
      runId,
      "coverage_and_context",
      z.looseObject({ checkPlan: z.custom<CheckPlan>() })
    )
    const checks = await runPlannedChecks(acquired.snapshot, covered.checkPlan, this.checkRuntime)

    await this.stage(
      runId,
      append,
      "verify_and_check",
      {
        responseArtifactId: responseArtifact.artifactId,
        dispositions: response.candidateDispositions,
        checks,
        blockerDecisions: findings.map((finding) => ({
          findingId: finding.id,
          eligible: false,
          failedInvariantIds: ["isolated_blocker_proof", "proof_sufficient"],
          reason: "Independent verification does not by itself establish blocking eligibility."
        })),
        jiraCriterionCoverage: response.jiraCriterionDispositions
      },
      attempt
    )
    await this.stage(runId, append, "reconcile", {
      findings,
      dismissed: response.candidateDispositions.filter((item) => item.state !== "verified"),
      duplicateGroups: []
    })
    const preflight = await this.stageValue(
      runId,
      "preflight_scope",
      z.looseObject({
        scopeDigest: z.string().length(64),
        headSha: z.string().min(7),
        baseSha: z.string().min(7).optional(),
        source: z.unknown()
      })
    )
    const unresolvedCandidates = response.candidateDispositions.filter(
      (item) => item.state === "needs_information"
    ).length
    const unresolvedCriteria = response.jiraCriterionDispositions.filter(
      (item) => item.status !== "verified"
    ).length
    const limitations = [
      ...(unresolvedCandidates
        ? [`blocked: ${unresolvedCandidates} candidate(s) still need information.`]
        : []),
      ...(unresolvedCriteria
        ? [`blocked: ${unresolvedCriteria} Jira acceptance criterion/criteria were not verified.`]
        : []),
      ...(checks.some((check) => check.status !== "passed")
        ? [
            `blocked: ${checks.filter((check) => check.status !== "passed").length} selected repository check(s) did not pass in a qualified sandbox.`
          ]
        : [])
    ]
    const source = this.sourceLabel(preflight.source)
    const intent = packet.jiraCriteria.length
      ? packet.jiraCriteria
          .map((criterion) => `${criterion.issueKey}: ${criterion.normalizedText}`)
          .join(" | ")
      : packet.jiraIssueKeys.length
        ? `${packet.jiraIssueKeys.join(", ")}: No deterministic acceptance criteria found`
        : "No Jira context supplied"
    const resultBase = {
      runId,
      source,
      scopeDigest: preflight.scopeDigest,
      ...(preflight.baseSha ? { baseSha: preflight.baseSha } : {}),
      headSha: preflight.headSha,
      intent,
      findings,
      checks,
      coverage: packet.coverage,
      limitations
    }
    const reviewDigest = canonicalDigest.json("ev.review.v1", resultBase)
    const result: ReviewResult = { ...resultBase, reviewDigest }
    const report = renderMarkdown(result)
    const reportErrors = validateOutput(report)

    if (reportErrors.length) {
      throw new Error(`Rendered review failed output safety validation: ${reportErrors.join(",")}`)
    }

    const stage7 = await this.stage(runId, append, "render_and_quality", {
      result,
      report,
      outputErrors: reportErrors
    })
    const progressedState = await this.store.state(runId)
    const stage8 = await this.stage(runId, append, "finalize", {
      reviewDigest,
      resultArtifact: stage7.artifactId,
      stageArtifacts: STAGES.slice(0, 6).flatMap(
        (stageId) => progressedState.stages[stageId].artifactIds
      )
    })

    await this.store.writeRunFile(runId, "review.json", `${JSON.stringify(result, null, 2)}\n`)
    await this.store.writeRunFile(runId, "report.md", report)
    await append({
      type: "run_finalized",
      stepId: "finalize",
      attempt: 1,
      artifactIds: [stage8.artifactId],
      payloadArtifactId: stage8.artifactId,
      payloadDigest: stage8.digest
    })

    if (packet.challenge) {
      const revalidated = await this.store.putArtifact(runId, "dependency-revalidation", {
        challengeId: packet.challenge.challengeId,
        findingId: packet.challenge.findingId,
        reviewRevision: packet.reviewRevision,
        reviewDigest
      })

      await append({
        type: "downstream_revalidated",
        stepId: "finalize",
        subcheckId: packet.challenge.findingId,
        attempt,
        artifactIds: [revalidated.artifactId],
        payloadArtifactId: revalidated.artifactId,
        payloadDigest: revalidated.digest
      })
    }

    return result
  }

  private async review(input: {
    runId?: string
    workerMode?: "built_in" | "harness"
    sourcePlan: unknown
    prepare: () => PreparedReview | Promise<PreparedReview>
  }): Promise<ReviewResult | PreparedHarnessReview> {
    const runId = input.runId ?? randomUUID()
    const config = await loadConfig(this.repositoryRoot)
    const append = this.appender(runId, 1)

    const bootstrap = await this.store.putArtifact(runId, "bootstrap-plan", {
      source: input.sourcePlan
    })

    await append({
      type: "bootstrap_planned",
      stepId: "bootstrap",
      attempt: 1,
      artifactIds: [bootstrap.artifactId],
      payloadArtifactId: bootstrap.artifactId,
      payloadDigest: bootstrap.digest
    })
    const prepared = await input.prepare()
    const title = decideJiraTitle(prepared.title)
    const titleArtifact = await this.store.putArtifact(runId, "jira-title-decision", title)

    await append({
      type: "jira_title_decided",
      stepId: "bootstrap",
      attempt: 1,
      artifactIds: [titleArtifact.artifactId],
      payloadArtifactId: titleArtifact.artifactId,
      payloadDigest: titleArtifact.digest
    })
    const hostArtifactRecords = await Promise.all(
      prepared.hostArtifacts.map((artifact) =>
        this.store.putArtifact(runId, "host-artifact", artifact)
      )
    )
    const jiraIssueRecords = await Promise.all(
      prepared.jiraIssues.map((issue) => this.store.putArtifact(runId, "jira-issue", issue))
    )
    const plan = await this.store.putArtifact(runId, "run-plan", {
      stages: STAGES,
      titleDecisionDigest: title.decisionDigest,
      feedback: config.feedback,
      requiredJiraKeys: [...title.detectedKeys, ...prepared.explicitJiraKeys],
      hostArtifactIds: hostArtifactRecords.map((artifact) => artifact.artifactId),
      jiraIssueArtifactIds: jiraIssueRecords.map((artifact) => artifact.artifactId)
    })

    await append({
      type: "run_planned",
      stepId: "bootstrap",
      attempt: 1,
      artifactIds: [plan.artifactId],
      payloadArtifactId: plan.artifactId,
      payloadDigest: plan.digest
    })
    const snapshot = await prepared.collectSnapshot()
    const stage1 = await this.stage(runId, append, "preflight_scope", {
      scopeDigest: snapshot.scopeDigest,
      headSha: snapshot.headSha,
      ...(snapshot.baseSha ? { baseSha: snapshot.baseSha } : {}),
      ...(snapshot.repositoryIdentity ? { repositoryIdentity: snapshot.repositoryIdentity } : {}),
      exclusions: [".ev-ultra-review/**"],
      source: input.sourcePlan
    })
    const profile = profileRepository(snapshot)
    const jiraAcquisition = prepared.jiraIssues.length
      ? {
          applicability: "required",
          keys: prepared.jiraIssues.map((issue) => issue.issueKey),
          status: "accepted",
          artifactIds: jiraIssueRecords.map((artifact) => artifact.artifactId)
        }
      : prepared.explicitJiraKeys.length
        ? {
            applicability: "required",
            keys: prepared.explicitJiraKeys,
            status: "blocked",
            reason: "No qualified Jira host artifacts were supplied for this local run."
          }
        : { applicability: "not_applicable", reason: "No Jira context was required." }
    const stage2 = await this.stage(runId, append, "acquire_and_profile", {
      snapshot,
      profile,
      hostArtifactIds: hostArtifactRecords.map((artifact) => artifact.artifactId),
      jira: jiraAcquisition
    })

    if (prepared.explicitJiraKeys.length && !prepared.jiraIssues.length) {
      throw new Error(`Run ${runId} blocked: explicit Jira context requires a qualified provider`)
    }

    const coverage = planCoverage(snapshot)
    const dimensionPlan = resolveDimensionPlan(coverage.units, profile)
    const selectedContext = await selectContext(snapshot, config.context)
    const checkPlan = planRepositoryChecks(selectedContext.files)
    const stage3 = await this.stage(runId, append, "coverage_and_context", {
      coverage,
      dimensionPlan,
      checkPlan,
      contextSelectionManifest: selectedContext.manifest,
      context: selectedContext.files.map((file) => ({ path: file.path, digest: file.digest }))
    })

    if (input.workerMode === "harness") {
      const harness = prepared.hostArtifacts[0]?.provenance.harness

      if (!harness) {
        throw new Error("Harness worker mode requires host artifact provenance")
      }

      const packet = createAnalysisPacket({
        schemaVersion: 1,
        kind: "analysis_packet",
        runId,
        reviewRevision: 1,
        harness,
        scopeDigest: snapshot.scopeDigest,
        attemptEpoch: 1,
        fencingToken: randomUUID(),
        committedThroughSequence: (await this.store.state(runId)).lastSequence,
        coveragePlanDigest: coverage.planDigest,
        dimensionPlanDigest: dimensionPlan.planDigest,
        context: {
          diff: snapshot.diff,
          files: selectedContext.files.map((file) => ({
            path: file.path,
            digest: file.digest,
            bytesBase64url: file.bytesBase64url
          }))
        },
        units: coverage.units.map((unit) => ({
          unitId: unit.unitId,
          path: unit.path,
          disposition: unit.disposition,
          evidenceIds: unit.evidenceIds
        })),
        dimensionPlanItems: dimensionPlan.items,
        jiraIssueKeys: prepared.jiraIssues.map((issue) => issue.issueKey),
        jiraCriteria: prepared.jiraIssues.flatMap((issue) =>
          issue.criteria.map((criterion) => ({
            issueKey: issue.issueKey,
            criterionId: criterion.criterionId,
            criterionDigest: criterion.criterionDigest,
            normalizedText: criterion.normalizedText,
            adfJsonPointer: criterion.adfJsonPointer
          }))
        )
      })
      const packetArtifact = await this.store.putArtifact(runId, "analysis-packet", packet)

      await append({
        type: "lease_acquired",
        stepId: "analyze",
        subcheckId: "ev-risk-analyzer",
        attempt: 1,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [packetArtifact.artifactId],
        payloadArtifactId: packetArtifact.artifactId,
        payloadDigest: packetArtifact.digest
      })
      await append({
        type: "model_invocation_started",
        stepId: "analyze",
        subcheckId: "ev-risk-analyzer",
        attempt: 1,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [packetArtifact.artifactId],
        payloadArtifactId: packetArtifact.artifactId,
        payloadDigest: packetArtifact.digest
      })
      const analysisPacketPath = await this.store.writeRunFile(
        runId,
        "analysis-packet.json",
        `${JSON.stringify(packet, null, 2)}\n`
      )

      return { runId, analysisPacketPath, packetDigest: packet.packetDigest }
    }

    const analysis = analyzeSnapshot(snapshot, coverage.units)
    const dimensionResults = dimensionPlan.items.map((item) => ({
      planItemId: item.planItemId,
      status: item.applicability === "required" ? "checked" : "not_applicable",
      evidenceIds: item.evidenceIds,
      candidateIds:
        analysis.unitResults.find((unit) => unit.unitId === item.coverageUnitId)?.candidateIds ??
        [],
      reason:
        item.applicability === "required"
          ? "Dimension inspected against immutable diff and selected source context."
          : "Compiled coverage policy made this unit not applicable."
    }))
    const stage4 = await this.stage(runId, append, "analyze", { analysis, dimensionResults })
    const dispositions = verifyCandidates(analysis.candidates, analysis.evidence)
    const findings = dispositions.flatMap((item) => (item.finding ? [item.finding] : []))
    const jiraCriterionCoverage = prepared.jiraIssues.flatMap((issue) =>
      issue.criteria.map((criterion) => ({
        issueKey: issue.issueKey,
        criterionId: criterion.criterionId,
        criterionDigest: criterion.criterionDigest,
        status: "not_verified",
        reason:
          "The criterion was supplied as immutable intent context, but deterministic rule analysis did not prove product-level satisfaction."
      }))
    )

    if (jiraCriterionCoverage.length) {
      const blocker = await this.store.putArtifact(runId, "verification-blocker", {
        unresolvedCriterionIds: jiraCriterionCoverage.map((criterion) => criterion.criterionId),
        reason:
          "The built-in rule analyzer cannot prove Jira acceptance criteria; harness analysis and independent verification are required."
      })

      await append({
        type: "step_started",
        stepId: "verify_and_check",
        subcheckId: "jira-criterion-coverage",
        attempt: 1,
        artifactIds: [],
        payloadDigest: canonicalDigest.json("ev.step-start.v1", {
          stageId: "verify_and_check",
          attempt: 1
        })
      })
      await append({
        type: "step_blocked",
        stepId: "verify_and_check",
        subcheckId: "jira-criterion-coverage",
        attempt: 1,
        artifactIds: [blocker.artifactId],
        payloadArtifactId: blocker.artifactId,
        payloadDigest: blocker.digest,
        validationErrors: ["verification.unresolved_jira_criteria"]
      })
      throw new Error(
        `Run ${runId} blocked: Jira acceptance criteria require review --prepare and the harness analyzer/verifier continuation.`
      )
    }

    const checks: ReviewCheckResult[] = await runPlannedChecks(
      snapshot,
      checkPlan,
      this.checkRuntime
    )

    const stage5 = await this.stage(runId, append, "verify_and_check", {
      dispositions,
      checks,
      blockerDecisions: findings.map((finding) => ({
        findingId: finding.id,
        eligible: false,
        failedInvariantIds: ["isolated_verifier", "proof_sufficient"],
        reason: "No independent complete blocker proof was produced."
      })),
      jiraCriterionCoverage
    })
    const stage6 = await this.stage(runId, append, "reconcile", {
      findings,
      dismissed: dispositions.filter((item) => item.state !== "verified"),
      duplicateGroups: []
    })
    const limitations = [
      snapshot.limitation,
      ...(checks.some((check) => check.status !== "passed")
        ? [
            `blocked: ${checks.filter((check) => check.status !== "passed").length} selected repository check(s) did not pass in a qualified sandbox.`
          ]
        : []),
      ...(jiraCriterionCoverage.length
        ? [
            `${jiraCriterionCoverage.length} Jira acceptance criterion/criteria remain not_verified; remote publication is prohibited.`
          ]
        : [])
    ].filter((item): item is string => Boolean(item))
    const intent = prepared.jiraIssues.length
      ? prepared.jiraIssues
          .map((issue) => {
            const criteria = issue.criteria.map((criterion) => criterion.normalizedText).join("; ")

            return `${issue.issueKey}: ${criteria || "No deterministic acceptance criteria found"}`
          })
          .join(" | ")
      : "No Jira context supplied"
    const resultBase = {
      runId,
      source: prepared.sourceLabel(snapshot),
      scopeDigest: snapshot.scopeDigest,
      ...(snapshot.baseSha ? { baseSha: snapshot.baseSha } : {}),
      headSha: snapshot.headSha,
      intent,
      findings,
      checks,
      coverage: {
        total: coverage.units.length,
        inspected: coverage.units.filter((item) => item.disposition === "inspect").length,
        excluded: coverage.units.filter((item) => item.disposition === "exclude").length,
        unsupported: coverage.units.filter((item) => item.disposition === "unsupported").length,
        dimensions: dimensionResults.length
      },
      limitations
    }
    const reviewDigest = canonicalDigest.json("ev.review.v1", resultBase)
    const result: ReviewResult = { ...resultBase, reviewDigest }
    const report = renderMarkdown(result)
    const reportErrors = validateOutput(report)

    if (reportErrors.length) {
      throw new Error(`Rendered review failed output safety validation: ${reportErrors.join(",")}`)
    }

    const stage7 = await this.stage(runId, append, "render_and_quality", {
      result,
      report,
      outputErrors: reportErrors
    })

    if (snapshot.source.kind === "working_tree") {
      const freshSnapshot = await this.git.collect(this.repositoryRoot, snapshot.source)

      if (freshSnapshot.scopeDigest !== snapshot.scopeDigest) {
        const drift = await this.store.putArtifact(runId, "scope-drift", {
          acceptedScopeDigest: snapshot.scopeDigest,
          liveScopeDigest: freshSnapshot.scopeDigest,
          detectedBefore: "finalize"
        })

        await append({
          type: "run_stale",
          stepId: "finalize",
          attempt: 1,
          artifactIds: [drift.artifactId],
          payloadArtifactId: drift.artifactId,
          payloadDigest: drift.digest
        })
        throw new Error("Working tree changed after snapshot acquisition; run marked stale")
      }
    }

    const stage8 = await this.stage(runId, append, "finalize", {
      reviewDigest,
      resultArtifact: stage7.artifactId,
      stageArtifacts: [
        stage1.artifactId,
        stage2.artifactId,
        stage3.artifactId,
        stage4.artifactId,
        stage5.artifactId,
        stage6.artifactId
      ]
    })

    await this.store.writeRunFile(runId, "review.json", `${JSON.stringify(result, null, 2)}\n`)
    await this.store.writeRunFile(runId, "report.md", report)
    await append({
      type: "run_finalized",
      stepId: "finalize",
      attempt: 1,
      artifactIds: [stage8.artifactId],
      payloadArtifactId: stage8.artifactId,
      payloadDigest: stage8.digest
    })

    return result
  }

  private async stage(
    runId: string,
    append: (
      input: Omit<NewRunEvent, "runId" | "reviewRevision" | "attemptEpoch" | "fencingToken">
    ) => Promise<unknown>,
    stageId: StageId,
    value: unknown,
    attempt = 1
  ) {
    await append({
      type: "step_started",
      stepId: stageId,
      attempt,
      artifactIds: [],
      payloadDigest: canonicalDigest.json("ev.step-start.v1", { stageId })
    })
    const artifact = await this.store.putArtifact(runId, stageId, value)

    await append({
      type: "artifact_accepted",
      stepId: stageId,
      attempt,
      artifactIds: [artifact.artifactId],
      payloadArtifactId: artifact.artifactId,
      payloadDigest: artifact.digest
    })
    await append({
      type: "step_succeeded",
      stepId: stageId,
      attempt,
      artifactIds: [artifact.artifactId],
      payloadArtifactId: artifact.artifactId,
      payloadDigest: artifact.digest
    })

    return artifact
  }

  private async stageValue<T>(runId: string, stepId: StageId, schema: ZodType<T>): Promise<T> {
    const events = await this.store.events(runId)
    const event = [...events]
      .reverse()
      .find((item) => item.type === "step_succeeded" && item.stepId === stepId)

    if (!event?.payloadArtifactId) {
      throw new Error(`No successful stage artifact exists for ${stepId}`)
    }

    const artifact = await this.store.getArtifact(runId, event.payloadArtifactId)

    return schema.parse(artifact.value)
  }

  private sourceLabel(value: unknown): string {
    const pullRequest = z
      .object({
        kind: z.literal("bitbucket_pr"),
        coordinates: z.object({
          workspace: z.string(),
          repository: z.string(),
          prId: z.number().int().positive()
        })
      })
      .safeParse(value)

    if (pullRequest.success) {
      return `Bitbucket PR ${pullRequest.data.coordinates.workspace}/${pullRequest.data.coordinates.repository}#${pullRequest.data.coordinates.prId}`
    }

    const local = z
      .object({
        kind: z.literal("local"),
        source: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("working_tree") }),
          z.object({ kind: z.literal("range"), range: z.string() }),
          z.object({ kind: z.literal("branch"), branch: z.string(), target: z.string() })
        ])
      })
      .safeParse(value)

    if (!local.success) {
      throw new Error("Harness review source coordinates are missing or invalid")
    }

    return local.data.source.kind === "working_tree"
      ? "working tree"
      : local.data.source.kind === "range"
        ? local.data.source.range
        : `${local.data.source.target}...${local.data.source.branch}`
  }

  private appender(runId: string, reviewRevision: number) {
    const fencingToken = randomUUID()
    const logger = new OperationalLogger(this.store.runDir(runId))

    return async (
      input: Omit<NewRunEvent, "runId" | "reviewRevision" | "attemptEpoch" | "fencingToken"> & {
        attemptEpoch?: number
      }
    ) => {
      const { attemptEpoch = 1, ...eventInput } = input
      const event = await this.store.append(runId, {
        ...eventInput,
        runId,
        reviewRevision,
        attemptEpoch,
        fencingToken
      })

      await logger.log({
        level: event.type === "step_failed" || event.type === "step_blocked" ? "warn" : "info",
        code: event.type,
        message: `Recorded ${event.type} for ${event.stepId}.`,
        sequence: event.sequence
      })

      if (
        event.type === "run_finalized" ||
        event.type === "step_blocked" ||
        event.type === "run_stale" ||
        event.type.startsWith("publication_")
      ) {
        await logger.reconcileMetrics(await this.store.events(runId))
      }

      return event
    }
  }

  private async invocationPacket<T>(runId: string, stepId: string, schema: ZodType<T>): Promise<T> {
    const events = await this.store.events(runId)
    const event = [...events]
      .reverse()
      .find((item) => item.type === "model_invocation_started" && item.stepId === stepId)

    if (!event?.payloadArtifactId) {
      throw new Error(`No committed worker packet exists for ${stepId}`)
    }

    const artifact = await this.store.getArtifact(runId, event.payloadArtifactId)

    return schema.parse(artifact.value)
  }

  private async workerAttempt(runId: string, stepId: string): Promise<number> {
    const events = await this.store.events(runId)
    const invocation = [...events]
      .reverse()
      .find((event) => event.type === "model_invocation_started" && event.stepId === stepId)

    if (!invocation) {
      throw new Error(`No worker invocation exists for ${stepId}`)
    }

    return invocation.attempt
  }

  private assertCurrentWorkerLease(
    packet: {
      runId: string
      reviewRevision: number
      packetDigest: string
      attemptEpoch: number
      fencingToken: string
    },
    value: unknown
  ): void {
    const binding = z
      .object({
        runId: z.string(),
        reviewRevision: z.number().int(),
        packetDigest: z.string(),
        attemptEpoch: z.number().int(),
        fencingToken: z.string()
      })
      .safeParse(value)

    if (
      binding.success &&
      (binding.data.runId !== packet.runId ||
        binding.data.reviewRevision !== packet.reviewRevision ||
        binding.data.packetDigest !== packet.packetDigest ||
        binding.data.attemptEpoch !== packet.attemptEpoch ||
        binding.data.fencingToken !== packet.fencingToken)
    ) {
      throw new Error("Stale worker lease or superseded packet; submission was ignored")
    }
  }

  private async renewWorkerPacket(
    runId: string,
    value: unknown
  ): Promise<{ artifactId: string; digest: string; attemptEpoch: number }> {
    const analysis = analysisPacketSchema.safeParse(value)

    if (analysis.success) {
      const { packetDigest: _packetDigest, ...base } = analysis.data
      const attemptEpoch = base.attemptEpoch + 1

      if (attemptEpoch > 3) {
        throw new Error("Worker packet attempt epoch ceiling exhausted")
      }

      const packet = createAnalysisPacket({
        ...base,
        attemptEpoch,
        fencingToken: randomUUID()
      })
      const artifact = await this.store.putArtifact(runId, "analysis-packet", packet)

      await this.store.writeRunFile(
        runId,
        "analysis-packet.json",
        `${JSON.stringify(packet, null, 2)}\n`
      )

      return { ...artifact, attemptEpoch }
    }

    const verification = verificationPacketSchema.safeParse(value)

    if (verification.success) {
      const { packetDigest: _packetDigest, ...base } = verification.data
      const attemptEpoch = base.attemptEpoch + 1

      if (attemptEpoch > 3) {
        throw new Error("Worker packet attempt epoch ceiling exhausted")
      }

      const packet = createVerificationPacket({
        ...base,
        attemptEpoch,
        fencingToken: randomUUID()
      })
      const artifact = await this.store.putArtifact(runId, "verification-packet", packet)

      await this.store.writeRunFile(
        runId,
        "verification-packet.json",
        `${JSON.stringify(packet, null, 2)}\n`
      )

      return { ...artifact, attemptEpoch }
    }

    throw new Error("Committed worker packet cannot be renewed")
  }

  private async rejectWorkerSubmission(input: {
    runId: string
    stepId: StageId
    subcheckId: string
    role: string
    packetDigest: string
    output: unknown
    error: unknown
  }): Promise<FeedbackEnvelope> {
    const state = await this.store.state(input.runId)
    const events = await this.store.events(input.runId)
    const config = await loadConfig(this.repositoryRoot)
    const feedbackHistory = await Promise.all(
      events
        .filter(
          (event) =>
            event.type === "feedback_issued" &&
            event.stepId === input.stepId &&
            event.subcheckId === input.subcheckId &&
            event.payloadArtifactId
        )
        .map(async (event) => {
          const artifact = await this.store.getArtifact<FeedbackEnvelope>(
            input.runId,
            event.payloadArtifactId as string
          )

          return artifact.value
        })
    )
    const controller = new FeedbackController(
      config.feedback.maxAttemptsPerSubcheck,
      config.feedback.maxEvidenceRequestsPerSubcheck,
      feedbackHistory
    )
    const failure = classifyWorkerValidationFailure(input.error)
    const currentInvocation = [...events]
      .reverse()
      .find((event) => event.type === "model_invocation_started" && event.stepId === input.stepId)

    if (!currentInvocation?.payloadArtifactId) {
      throw new Error(`No committed invocation exists for ${input.stepId}`)
    }

    const feedback = controller.reject({
      stepId: input.stepId,
      subcheckId: input.subcheckId,
      role: input.role,
      attemptEpoch: currentInvocation.attemptEpoch,
      rejectedAttemptId: currentInvocation.eventDigest,
      effectiveInputDigest: input.packetDigest,
      rejectionKind: failure.rejectionKind,
      violatedInvariantIds: failure.violatedInvariantIds,
      missingEvidenceIds: failure.missingEvidenceIds,
      output: input.output
    })
    const append = this.appender(input.runId, state.reviewRevision)
    const rejectionArtifact = await this.store.putArtifact(input.runId, "worker-rejection", {
      stepId: input.stepId,
      subcheckId: input.subcheckId,
      attempt: feedback.attempt,
      errorName: input.error instanceof Error ? input.error.name : "ValidationError",
      message: failure.message.slice(0, 2_000),
      outputFingerprint: feedback.outputFingerprint
    })

    await append({
      type: "model_invocation_completed",
      stepId: input.stepId,
      subcheckId: input.subcheckId,
      attempt: feedback.attempt,
      attemptEpoch: currentInvocation.attemptEpoch,
      artifactIds: [rejectionArtifact.artifactId],
      payloadArtifactId: rejectionArtifact.artifactId,
      payloadDigest: rejectionArtifact.digest
    })
    await append({
      type: "artifact_rejected",
      stepId: input.stepId,
      subcheckId: input.subcheckId,
      attempt: feedback.attempt,
      attemptEpoch: currentInvocation.attemptEpoch,
      artifactIds: [rejectionArtifact.artifactId],
      payloadArtifactId: rejectionArtifact.artifactId,
      payloadDigest: rejectionArtifact.digest,
      validationErrors: feedback.violatedInvariantIds
    })
    const feedbackArtifact = await this.store.putArtifact(
      input.runId,
      "feedback-envelope",
      feedback
    )

    await append({
      type: "feedback_issued",
      stepId: input.stepId,
      subcheckId: input.subcheckId,
      attempt: feedback.attempt,
      attemptEpoch: currentInvocation.attemptEpoch,
      artifactIds: [feedbackArtifact.artifactId],
      payloadArtifactId: feedbackArtifact.artifactId,
      payloadDigest: feedbackArtifact.digest
    })
    await this.store.writeRunFile(
      input.runId,
      input.stepId === "analyze" ? "analysis-feedback.json" : "verification-feedback.json",
      `${JSON.stringify(feedback, null, 2)}\n`
    )
    const packetArtifact = await this.store.getArtifact(
      input.runId,
      currentInvocation.payloadArtifactId
    )

    await append({
      type: "lease_expired",
      stepId: input.stepId,
      subcheckId: input.subcheckId,
      attempt: feedback.attempt,
      attemptEpoch: currentInvocation.attemptEpoch,
      artifactIds: [packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })

    if (feedback.allowedNextAction === "retry_same_step") {
      const renewed = await this.renewWorkerPacket(input.runId, packetArtifact.value)

      await append({
        type: "lease_acquired",
        stepId: input.stepId,
        subcheckId: input.subcheckId,
        attempt: feedback.attempt + 1,
        attemptEpoch: renewed.attemptEpoch,
        artifactIds: [renewed.artifactId],
        payloadArtifactId: renewed.artifactId,
        payloadDigest: renewed.digest
      })
      await append({
        type: "model_invocation_started",
        stepId: input.stepId,
        subcheckId: input.subcheckId,
        attempt: feedback.attempt + 1,
        attemptEpoch: renewed.attemptEpoch,
        artifactIds: [renewed.artifactId, feedbackArtifact.artifactId],
        payloadArtifactId: renewed.artifactId,
        payloadDigest: renewed.digest
      })
    } else {
      await append({
        type: "step_started",
        stepId: input.stepId,
        subcheckId: input.subcheckId,
        attempt: feedback.attempt,
        attemptEpoch: currentInvocation.attemptEpoch,
        artifactIds: [],
        payloadDigest: canonicalDigest.json("ev.step-start.v1", {
          stageId: input.stepId,
          attempt: feedback.attempt
        })
      })
      await append({
        type: "step_blocked",
        stepId: input.stepId,
        subcheckId: input.subcheckId,
        attempt: feedback.attempt,
        attemptEpoch: currentInvocation.attemptEpoch,
        artifactIds: [feedbackArtifact.artifactId],
        payloadArtifactId: feedbackArtifact.artifactId,
        payloadDigest: feedbackArtifact.digest,
        validationErrors: feedback.violatedInvariantIds
      })
    }

    return feedback
  }
}
