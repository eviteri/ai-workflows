import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { decideJiraTitle } from "../normalization/jira.js"
import { LocalGitSource, type LocalSource } from "../sources/local-git.js"
import { loadConfig } from "../config.js"
import type { NewRunEvent } from "../domain/events.js"
import { STAGES, type StageId } from "../domain/workflow.js"
import { JsonlRunStore } from "../persistence/jsonl-run-store.js"
import { OperationalLogger } from "../logging/operational-logger.js"
import { canonicalDigest } from "../security/canonical-digest.js"
import { profileRepository } from "../context/repository-profiler.js"
import { planCoverage } from "../review/coverage.js"
import { resolveDimensionPlan } from "../review/policies/index.js"
import { analyzeSnapshot } from "../review/candidate-analyzer.js"
import { verifyCandidates } from "../review/finding-verifier.js"
import { renderMarkdown, type ReviewResult } from "../review/renderer.js"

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
    const runId = options.runId ?? randomUUID()
    const config = await loadConfig(this.repositoryRoot)
    const fencingToken = randomUUID()
    const logger = new OperationalLogger(this.store.runDir(runId))

    const append = async (
      input: Omit<NewRunEvent, "runId" | "reviewRevision" | "attemptEpoch" | "fencingToken">
    ) => {
      const event = await this.store.append(runId, {
        ...input,
        runId,
        reviewRevision: 1,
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

    const bootstrap = await this.store.putArtifact(runId, "bootstrap-plan", {
      source,
      jiraKeys: options.jiraKeys ?? []
    })

    await append({
      type: "bootstrap_planned",
      stepId: "bootstrap",
      attempt: 1,
      artifactIds: [bootstrap.artifactId],
      payloadArtifactId: bootstrap.artifactId,
      payloadDigest: bootstrap.digest
    })
    const title = decideJiraTitle("")
    const titleArtifact = await this.store.putArtifact(runId, "jira-title-decision", title)

    await append({
      type: "jira_title_decided",
      stepId: "bootstrap",
      attempt: 1,
      artifactIds: [titleArtifact.artifactId],
      payloadArtifactId: titleArtifact.artifactId,
      payloadDigest: titleArtifact.digest
    })
    const plan = await this.store.putArtifact(runId, "run-plan", {
      stages: STAGES,
      titleDecisionDigest: title.decisionDigest,
      feedback: config.feedback
    })

    await append({
      type: "run_planned",
      stepId: "bootstrap",
      attempt: 1,
      artifactIds: [plan.artifactId],
      payloadArtifactId: plan.artifactId,
      payloadDigest: plan.digest
    })
    const snapshot = await this.git.collect(this.repositoryRoot, source)
    const stage1 = await this.stage(runId, append, "preflight_scope", {
      scopeDigest: snapshot.scopeDigest,
      headSha: snapshot.headSha,
      ...(snapshot.baseSha ? { baseSha: snapshot.baseSha } : {}),
      exclusions: [".ev-ultra-review/**"],
      source: snapshot.source
    })
    const profile = profileRepository(snapshot)
    const stage2 = await this.stage(runId, append, "acquire_and_profile", {
      snapshot,
      profile,
      jira: options.jiraKeys?.length
        ? {
            applicability: "required",
            keys: options.jiraKeys,
            status: "blocked",
            reason: "No qualified Jira provider configured for this local run."
          }
        : { applicability: "not_applicable", reason: "No Jira context supplied for non-PR source." }
    })

    if (options.jiraKeys?.length) {
      throw new Error(`Run ${runId} blocked: explicit Jira context requires a qualified provider`)
    }

    const coverage = planCoverage(snapshot)
    const dimensionPlan = resolveDimensionPlan(coverage.units, profile)
    const stage3 = await this.stage(runId, append, "coverage_and_context", {
      coverage,
      dimensionPlan,
      context: snapshot.files.map((file) => ({ path: file.path, digest: file.digest }))
    })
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
    const stage5 = await this.stage(runId, append, "verify_and_check", {
      dispositions,
      checks: [],
      blockerDecisions: findings.map((finding) => ({
        findingId: finding.id,
        eligible: false,
        failedInvariantIds: ["isolated_verifier", "proof_sufficient"],
        reason: "No independent complete blocker proof was produced."
      })),
      jiraCriterionCoverage: []
    })
    const stage6 = await this.stage(runId, append, "reconcile", {
      findings,
      dismissed: dispositions.filter((item) => item.state !== "verified"),
      duplicateGroups: []
    })
    const limitations = [snapshot.limitation].filter((item): item is string => Boolean(item))
    const resultBase = {
      runId,
      source:
        source.kind === "working_tree"
          ? "working tree"
          : source.kind === "range"
            ? source.range
            : `${source.target}...${source.branch}`,
      scopeDigest: snapshot.scopeDigest,
      ...(snapshot.baseSha ? { baseSha: snapshot.baseSha } : {}),
      headSha: snapshot.headSha,
      intent: "No Jira context supplied",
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
}
