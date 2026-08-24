import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { z, type ZodType } from "zod"
import { decideJiraTitle } from "../normalization/jira.js"
import {
  normalizeJiraIssue,
  type AdfNode,
  type NormalizedJiraIssue
} from "../normalization/jira.js"
import { LocalGitSource, type LocalSource } from "../sources/local-git.js"
import {
  parseBitbucketPrCoordinates,
  validatePullRequestHostArtifacts
} from "../sources/bitbucket-pr.js"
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
  verificationPacketSchema
} from "../domain/worker-artifact.js"
import { STAGES, type StageId } from "../domain/workflow.js"
import { verifiedFindingSchema } from "../domain/artifacts.js"
import { JsonlRunStore } from "../persistence/jsonl-run-store.js"
import { OperationalLogger } from "../logging/operational-logger.js"
import { canonicalDigest } from "../security/canonical-digest.js"
import { profileRepository } from "../context/repository-profiler.js"
import { planCoverage } from "../review/coverage.js"
import { resolveDimensionPlan } from "../review/policies/index.js"
import { analyzeSnapshot } from "../review/candidate-analyzer.js"
import { verifyCandidates } from "../review/finding-verifier.js"
import { renderMarkdown, type ReviewResult } from "../review/renderer.js"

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
    private readonly git = new LocalGitSource()
  ) {
    this.store = new JsonlRunStore(repositoryRoot)
  }

  async reviewLocal(
    source: LocalSource,
    options: { runId?: string; jiraKeys?: string[] } = {}
  ): Promise<ReviewResult> {
    const result = await this.review({
      ...(options.runId ? { runId: options.runId } : {}),
      sourcePlan: { kind: "local", source, explicitJiraKeys: options.jiraKeys ?? [] },
      prepare: () => ({
        title: "",
        collectSnapshot: () => this.git.collect(this.repositoryRoot, source),
        sourceLabel: () =>
          source.kind === "working_tree"
            ? "working tree"
            : source.kind === "range"
              ? source.range
              : `${source.target}...${source.branch}`,
        explicitJiraKeys: options.jiraKeys ?? [],
        jiraIssues: [],
        hostArtifacts: []
      })
    })

    if ("analysisPacketPath" in result) {
      throw new Error("Local review unexpectedly entered harness worker mode")
    }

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
            const snapshot = await this.git.collect(this.repositoryRoot, source)
            const expectedPaths = pr.diffstat.map((item) => item.path).sort()
            const actualPaths = [...snapshot.changedPaths].sort()

            if (snapshot.baseSha !== pr.baseSha || snapshot.headSha !== pr.headSha) {
              throw new Error("Local Git commits do not match the Bitbucket PR snapshot")
            }

            if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
              throw new Error("Local Git changed paths do not match complete Bitbucket diffstat")
            }

            return {
              ...snapshot,
              scopeDigest: canonicalDigest.json(
                "ev.pr-scope.v1",
                {
                  localScopeDigest: snapshot.scopeDigest,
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
    const response = validateAnalysisResponse(packet, createAnalysisResponse(value))

    if (response.dimensionResults.some((item) => item.status === "blocked")) {
      throw new Error("Analysis response contains blocked required dimensions")
    }

    const append = this.appender(runId, state.reviewRevision)
    const responseArtifact = await this.store.putArtifact(runId, "analysis-response", response)

    await append({
      type: "model_invocation_completed",
      stepId: "analyze",
      subcheckId: "ev-risk-analyzer",
      attempt: 1,
      artifactIds: [responseArtifact.artifactId],
      payloadArtifactId: responseArtifact.artifactId,
      payloadDigest: responseArtifact.digest
    })
    await this.stage(runId, append, "analyze", {
      responseArtifactId: responseArtifact.artifactId,
      analysis: {
        candidates: response.candidates,
        evidence: response.evidence,
        unitResults: response.unitResults
      },
      dimensionResults: response.dimensionResults
    })
    const verificationPacket = createVerificationPacket({
      schemaVersion: 1,
      kind: "verification_packet",
      runId,
      reviewRevision: state.reviewRevision,
      harness: packet.harness,
      scopeDigest: packet.scopeDigest,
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
      type: "model_invocation_started",
      stepId: "verify_and_check",
      subcheckId: "ev-finding-verifier",
      attempt: 1,
      artifactIds: [packetArtifact.artifactId],
      payloadArtifactId: packetArtifact.artifactId,
      payloadDigest: packetArtifact.digest
    })
    const verificationPacketPath = path.join(this.store.runDir(runId), "verification-packet.json")

    await writeFile(verificationPacketPath, `${JSON.stringify(verificationPacket, null, 2)}\n`, {
      mode: 0o600
    })

    return {
      runId,
      verificationPacketPath,
      packetDigest: verificationPacket.packetDigest
    }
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
    const response = validateVerificationResponse(packet, createVerificationResponse(value))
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
      attempt: 1,
      artifactIds: [responseArtifact.artifactId],
      payloadArtifactId: responseArtifact.artifactId,
      payloadDigest: responseArtifact.digest
    })
    await this.stage(runId, append, "verify_and_check", {
      responseArtifactId: responseArtifact.artifactId,
      dispositions: response.candidateDispositions,
      checks: [],
      blockerDecisions: findings.map((finding) => ({
        findingId: finding.id,
        eligible: false,
        failedInvariantIds: ["isolated_blocker_proof", "proof_sufficient"],
        reason: "Independent verification does not by itself establish blocking eligibility."
      })),
      jiraCriterionCoverage: response.jiraCriterionDispositions
    })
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
      checks: [],
      coverage: packet.coverage,
      limitations
    }
    const reviewDigest = canonicalDigest.json("ev.review.v1", resultBase)
    const result: ReviewResult = { ...resultBase, reviewDigest }
    const report = renderMarkdown(result)
    const stage7 = await this.stage(runId, append, "render_and_quality", {
      result,
      report,
      outputErrors: []
    })
    const progressedState = await this.store.state(runId)
    const stage8 = await this.stage(runId, append, "finalize", {
      reviewDigest,
      resultArtifact: stage7.artifactId,
      stageArtifacts: STAGES.slice(0, 6).flatMap(
        (stageId) => progressedState.stages[stageId].artifactIds
      )
    })

    await writeFile(
      path.join(this.store.runDir(runId), "review.json"),
      `${JSON.stringify(result, null, 2)}\n`,
      { mode: 0o600 }
    )
    await writeFile(path.join(this.store.runDir(runId), "report.md"), report, { mode: 0o600 })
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

    if (prepared.explicitJiraKeys.length) {
      throw new Error(`Run ${runId} blocked: explicit Jira context requires a qualified provider`)
    }

    const coverage = planCoverage(snapshot)
    const dimensionPlan = resolveDimensionPlan(coverage.units, profile)
    const stage3 = await this.stage(runId, append, "coverage_and_context", {
      coverage,
      dimensionPlan,
      context: snapshot.files.map((file) => ({ path: file.path, digest: file.digest }))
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
        committedThroughSequence: (await this.store.state(runId)).lastSequence,
        coveragePlanDigest: coverage.planDigest,
        dimensionPlanDigest: dimensionPlan.planDigest,
        context: {
          diff: snapshot.diff,
          files: snapshot.files.map((file) => ({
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
        type: "model_invocation_started",
        stepId: "analyze",
        subcheckId: "ev-risk-analyzer",
        attempt: 1,
        artifactIds: [packetArtifact.artifactId],
        payloadArtifactId: packetArtifact.artifactId,
        payloadDigest: packetArtifact.digest
      })
      const analysisPacketPath = path.join(this.store.runDir(runId), "analysis-packet.json")

      await writeFile(analysisPacketPath, `${JSON.stringify(packet, null, 2)}\n`, { mode: 0o600 })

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
    const stage5 = await this.stage(runId, append, "verify_and_check", {
      dispositions,
      checks: [],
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
      checks: [],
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
    const stage7 = await this.stage(runId, append, "render_and_quality", {
      result,
      report,
      outputErrors: []
    })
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

    await writeFile(
      path.join(this.store.runDir(runId), "review.json"),
      `${JSON.stringify(result, null, 2)}\n`,
      { mode: 0o600 }
    )
    await writeFile(path.join(this.store.runDir(runId), "report.md"), report, { mode: 0o600 })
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
    value: unknown
  ) {
    await append({
      type: "step_started",
      stepId: stageId,
      attempt: 1,
      artifactIds: [],
      payloadDigest: canonicalDigest.json("ev.step-start.v1", { stageId })
    })
    const artifact = await this.store.putArtifact(runId, stageId, value)

    await append({
      type: "artifact_accepted",
      stepId: stageId,
      attempt: 1,
      artifactIds: [artifact.artifactId],
      payloadArtifactId: artifact.artifactId,
      payloadDigest: artifact.digest
    })
    await append({
      type: "step_succeeded",
      stepId: stageId,
      attempt: 1,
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
    const parsed = z
      .object({
        kind: z.literal("bitbucket_pr"),
        coordinates: z.object({
          workspace: z.string(),
          repository: z.string(),
          prId: z.number().int().positive()
        })
      })
      .safeParse(value)

    if (!parsed.success) {
      throw new Error("Harness review source coordinates are missing or invalid")
    }

    return `Bitbucket PR ${parsed.data.coordinates.workspace}/${parsed.data.coordinates.repository}#${parsed.data.coordinates.prId}`
  }

  private appender(runId: string, reviewRevision: number) {
    const fencingToken = randomUUID()
    const logger = new OperationalLogger(this.store.runDir(runId))

    return async (
      input: Omit<NewRunEvent, "runId" | "reviewRevision" | "attemptEpoch" | "fencingToken">
    ) => {
      const event = await this.store.append(runId, {
        ...input,
        runId,
        reviewRevision,
        attemptEpoch: 1,
        fencingToken
      })

      await logger.log({
        level: event.type === "step_failed" || event.type === "step_blocked" ? "warn" : "info",
        code: event.type,
        message: `Recorded ${event.type} for ${event.stepId}.`,
        sequence: event.sequence
      })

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
}
