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
import type { NewRunEvent, RunEventType } from "../domain/events.js"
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
import {
  PublicationGate,
  createInteractiveApproval,
  prepareCorrectionIntent,
  prepareIntent,
  type PublicationIdentity,
  type PublicationIntent
} from "../publication/publication-gate.js"
import { renderFindingComment, serializeComment } from "../publication/conventional-comments.js"
import {
  createLeaseBoundExecutionPacket,
  createPublicationPreflightPacket,
  createPublicationExecutionPacket,
  parsePublicationIdentityArtifact,
  publicationExecutionPacketSchema,
  publicationIdentityFromArtifact,
  publicationPreflightPacketSchema,
  renewPublicationPreflightPacket,
  validatePublicationPreflightResponse,
  validatePublicationExecutionResponse,
  type PublicationExecutionPacket,
  type PublicationIdentityArtifact,
  type PublicationPreflightPacket,
  type PublicationPreflightResponse
} from "../publication/publication-handoff.js"
import {
  assertTrustedPublicationIdentity,
  parsePublicationTrustPolicy
} from "../publication/publication-trust.js"
import {
  assertAutomationIdentity,
  assertAutomationIntent,
  assertAutomationAuthorityReady,
  assertAutomationPolicyContinuation,
  parseTrustedAutomationPolicy,
  type TrustedAutomationPolicy
} from "../publication/automation-policy.js"
import { QualificationHistory } from "../qualification/qualification-history.js"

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

export interface PreparedPublication {
  runId: string
  intentPath: string
  intentDigest: string
}

export interface ApprovedPublication {
  runId: string
  packetPath: string
  packetDigest: string
}

export interface PublicationSubmission {
  runId: string
  state: "completed" | "partial" | "failed"
  resultPath: string
  recoveryPacketPath?: string
}

export interface ResumedPublication {
  packetPath?: string
  packetDigest?: string
  kind: "preflight" | "execution" | "completed"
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
  readonly qualificationHistory: QualificationHistory

  constructor(
    readonly repositoryRoot: string,
    private readonly git = new LocalGitSource(),
    private readonly checkRuntime?: ReviewCheckRuntime
  ) {
    this.store = new JsonlRunStore(repositoryRoot)
    this.qualificationHistory = new QualificationHistory(repositoryRoot)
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
    automationPolicy?: TrustedAutomationPolicy
  }): Promise<PreparedHarnessReview>

  async reviewPullRequest(input: {
    coordinates: string
    hostArtifacts: unknown[]
    runId?: string
    workerMode?: "built_in"
    automationPolicy?: TrustedAutomationPolicy
  }): Promise<ReviewResult>

  async reviewPullRequest(input: {
    coordinates: string
    hostArtifacts: unknown[]
    runId?: string
    workerMode?: "built_in" | "harness"
    automationPolicy?: TrustedAutomationPolicy
  }): Promise<ReviewResult | PreparedHarnessReview> {
    const coordinates = parseBitbucketPrCoordinates(input.coordinates)

    return this.review({
      ...(input.runId ? { runId: input.runId } : {}),
      workerMode: input.workerMode ?? "built_in",
      sourcePlan: {
        kind: "bitbucket_pr",
        coordinates,
        ...(input.automationPolicy
          ? {
              publicationMode: "automated",
              automationPolicyDigest: input.automationPolicy.policyDigest,
              automationPolicyPathDigest: input.automationPolicy.canonicalPathDigest
            }
          : {})
      },
      ...(input.automationPolicy ? { automationPolicy: input.automationPolicy } : {}),
      prepare: () => {
        const hostArtifacts = input.hostArtifacts.map(parseHostArtifactInput)
        const accepted = validatePullRequestHostArtifacts(coordinates, hostArtifacts)

        if (
          input.automationPolicy &&
          accepted.bitbucket.provenance.harness !== input.automationPolicy.qualification.harness
        ) {
          throw new Error(
            "Automated review host artifacts do not match the qualified policy harness"
          )
        }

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

        if (
          input.automationPolicy?.source === "protected_base_revision" &&
          input.automationPolicy.protectedBaseSha !== pr.baseSha
        ) {
          throw new Error(
            "Protected-base automation policy commit does not match the PR destination base SHA"
          )
        }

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

  async preparePublication(
    runId: string,
    freshBitbucketArtifact: unknown,
    identityValue: unknown,
    trustPolicyValue: unknown,
    options: { correctionFindingId?: string } = {}
  ): Promise<PreparedPublication> {
    const state = await this.store.state(runId)

    if (!state.finalized || state.stale || state.cancelled) {
      throw new Error("Publication preparation requires the fresh latest finalized review")
    }

    if (state.publication.status !== "none") {
      throw new Error("The current review revision already has publication work")
    }

    const hostArtifact = parseHostArtifactInput(freshBitbucketArtifact)

    if (hostArtifact.capabilityId !== "scm.bitbucket.pr.read") {
      throw new Error("Publication preflight requires a fresh Bitbucket PR host artifact")
    }

    const identityArtifact = parsePublicationIdentityArtifact(identityValue)
    const automated = identityArtifact.trustSource === "automation_policy_broker"
    const automationPolicyWasLoaded = (await this.store.events(runId)).some(
      (event) => event.type === "automation_policy_loaded"
    )

    if (automated !== automationPolicyWasLoaded) {
      throw new Error("Publication authority mode does not match the review bootstrap")
    }

    const trustPolicy = automated
      ? parseTrustedAutomationPolicy(trustPolicyValue)
      : parsePublicationTrustPolicy(trustPolicyValue)

    if (automated) {
      const automationPolicy = trustPolicy as TrustedAutomationPolicy

      await this.assertAutomationPolicyCurrent(automationPolicy)
      assertAutomationIdentity(automationPolicy, identityArtifact)
      const loadedPolicy = await this.latestEventArtifact<TrustedAutomationPolicy>(
        runId,
        "automation_policy_loaded"
      )

      assertAutomationPolicyContinuation(
        loadedPolicy.value,
        automationPolicy,
        hostArtifact.payload.baseSha
      )

      if (
        automationPolicy.source === "protected_base_revision" &&
        automationPolicy.protectedBaseSha !== hostArtifact.payload.baseSha
      ) {
        throw new Error(
          "Protected-base automation policy no longer matches the PR destination base SHA"
        )
      }
    } else {
      assertTrustedPublicationIdentity(
        trustPolicy as ReturnType<typeof parsePublicationTrustPolicy>,
        identityArtifact
      )
    }

    if (hostArtifact.provenance.harness !== identityArtifact.provenance.harness) {
      throw new Error("Publication identity and fresh PR state must originate from one harness")
    }

    const preflight = await this.stageValue(
      runId,
      "preflight_scope",
      z.looseObject({
        headSha: z.string().min(7),
        source: z.object({
          kind: z.literal("bitbucket_pr"),
          coordinates: z.object({
            workspace: z.string(),
            repository: z.string(),
            prId: z.number().int().positive()
          })
        })
      })
    )
    const destination = {
      workspace: preflight.source.coordinates.workspace,
      repository: preflight.source.coordinates.repository,
      pullRequestId: preflight.source.coordinates.prId
    }
    const fresh = hostArtifact.payload
    const freshTitleDecision = decideJiraTitle(fresh.title)
    const titleEvent = [...(await this.store.events(runId))]
      .reverse()
      .find((event) => event.type === "jira_title_decided")

    if (!titleEvent?.payloadArtifactId) {
      throw new Error("Publication preflight cannot resolve the committed title decision")
    }

    const committedTitle = await this.store.getArtifact<ReturnType<typeof decideJiraTitle>>(
      runId,
      titleEvent.payloadArtifactId
    )

    if (
      fresh.workspace !== destination.workspace ||
      fresh.repository !== destination.repository ||
      fresh.prId !== destination.pullRequestId ||
      fresh.headSha !== preflight.headSha ||
      fresh.state.toUpperCase() !== "OPEN" ||
      freshTitleDecision.titleDigest !== committedTitle.value.titleDigest ||
      freshTitleDecision.decisionDigest !== committedTitle.value.decisionDigest
    ) {
      const drift = await this.store.putArtifact(runId, "publication-preflight-drift", {
        destination,
        committedHeadSha: preflight.headSha,
        freshHeadSha: fresh.headSha,
        committedTitleDecisionDigest: committedTitle.value.decisionDigest,
        freshTitleDecisionDigest: freshTitleDecision.decisionDigest
      })
      const append = this.appender(runId, state.reviewRevision)

      await append({
        type: "run_stale",
        stepId: "publication",
        attempt: 1,
        artifactIds: [drift.artifactId],
        payloadArtifactId: drift.artifactId,
        payloadDigest: drift.digest
      })
      throw new Error("Fresh Bitbucket state does not match the finalized review")
    }

    const review = this.parseStoredReview(
      JSON.parse(await readFile(path.join(this.store.runDir(runId), "review.json"), "utf8"))
    )

    if (
      review.coverage.inspected !== review.coverage.total ||
      review.coverage.excluded > 0 ||
      review.coverage.unsupported > 0 ||
      review.checks.some((check) => check.status !== "passed")
    ) {
      throw new Error("Incomplete coverage or non-passing checks prohibit publication")
    }

    const changedPaths = new Map(fresh.diffstat.map((item) => [item.path, item.status]))

    if (!options.correctionFindingId) {
      for (const finding of review.findings) {
        if (
          finding.location.side !== "new" ||
          finding.location.revision.kind !== "commit" ||
          finding.location.revision.commitSha !== fresh.headSha ||
          !changedPaths.has(finding.location.path) ||
          ["deleted", "binary"].includes(changedPaths.get(finding.location.path) as string)
        ) {
          throw new Error(
            `Finding ${finding.id} does not have a fresh publishable inline coordinate`
          )
        }
      }
    }

    const identity = publicationIdentityFromArtifact(identityArtifact)
    const intent = options.correctionFindingId
      ? await this.prepareFindingCorrection({
          runId,
          findingId: options.correctionFindingId,
          destination,
          headSha: fresh.headSha,
          titleDigest: freshTitleDecision.titleDigest,
          reviewRevision: state.reviewRevision,
          identity,
          evidenceDigests: state.stages.verify_and_check.artifactIds
        })
      : prepareIntent(
          review,
          destination,
          freshTitleDecision.titleDigest,
          identity,
          state.reviewRevision
        )

    if (automated) {
      if (!fresh.baseRef) {
        throw new Error("Automated publication requires the Bitbucket destination base ref")
      }

      const automationPolicy = trustPolicy as TrustedAutomationPolicy

      assertAutomationIntent(
        automationPolicy,
        intent,
        fresh.baseRef,
        automationPolicy.publicationLeaseProviderId
      )
    }

    const hostRecord = await this.store.putArtifact(runId, "publication-fresh-state", hostArtifact)
    const identityRecord = await this.store.putArtifact(
      runId,
      "publication-identity",
      identityArtifact
    )
    const intentRecord = await this.store.putArtifact(runId, "publication-intent", intent)
    const trustRecord = await this.store.putArtifact(
      runId,
      automated ? "automation-policy" : "publication-trust-policy",
      trustPolicy
    )
    const preparation = await this.store.putArtifact(runId, "publication-preparation", {
      intentArtifactId: intentRecord.artifactId,
      identityArtifactId: identityRecord.artifactId,
      trustPolicyArtifactId: trustRecord.artifactId,
      freshStateArtifactId: hostRecord.artifactId,
      harness: identityArtifact.provenance.harness,
      authorityMode: automated ? "automated" : "interactive"
    })
    const append = this.appender(runId, state.reviewRevision)

    await append({
      type: "publication_prepared",
      stepId: "publication",
      attempt: 1,
      artifactIds: [
        preparation.artifactId,
        intentRecord.artifactId,
        identityRecord.artifactId,
        trustRecord.artifactId,
        hostRecord.artifactId
      ],
      payloadArtifactId: preparation.artifactId,
      payloadDigest: preparation.digest
    })
    const intentPath = await this.store.writeRunFile(
      runId,
      "publication-intent.json",
      `${JSON.stringify(intent, null, 2)}\n`
    )

    return { runId, intentPath, intentDigest: intent.intentDigest }
  }

  async approvePublication(
    runId: string,
    intentDigest: string,
    markerKey: Uint8Array,
    userProvenanceArtifactId: string
  ): Promise<ApprovedPublication> {
    const state = await this.store.state(runId)

    if (!state.finalized || state.stale || state.publication.status !== "prepared") {
      throw new Error("Publication approval requires the fresh prepared intent")
    }

    const preparation = await this.latestEventArtifact<{
      intentArtifactId: string
      identityArtifactId: string
      harness: "copilot" | "opencode"
    }>(runId, "publication_prepared")
    const intentRecord = await this.store.getArtifact<PublicationIntent>(
      runId,
      preparation.value.intentArtifactId
    )
    const identityRecord = await this.store.getArtifact<PublicationIdentityArtifact>(
      runId,
      preparation.value.identityArtifactId
    )
    const identityArtifact = parsePublicationIdentityArtifact(identityRecord.value)
    const identity = publicationIdentityFromArtifact(identityArtifact)
    const intent = intentRecord.value

    if (intent.intentDigest !== intentDigest) {
      throw new Error("Approved intent digest does not match the prepared preview")
    }

    if (userProvenanceArtifactId !== identity.approvalAuthorityId) {
      throw new Error(
        "Interactive approval authority is not pinned by the publication trust policy"
      )
    }

    const approval = createInteractiveApproval(intent, identity, 300_000, userProvenanceArtifactId)
    const authorization = new PublicationGate().approve(intent, identity, approval)
    const approvalRecord = await this.store.putArtifact(runId, "interactive-approval", approval)
    const authorizationRecord = await this.store.putArtifact(runId, "publication-authorization", {
      authorizationArtifactId: authorization.authorizationArtifactId,
      publicationIdentityDigest: authorization.publicationIdentityDigest,
      intentDigest: authorization.intentDigest,
      replayTokenDigest: authorization.replayTokenDigest
    })
    const append = this.appender(runId, state.reviewRevision)

    await append({
      type: "publication_approved",
      stepId: "publication",
      attempt: 1,
      artifactIds: [approvalRecord.artifactId, authorizationRecord.artifactId],
      payloadArtifactId: approvalRecord.artifactId,
      payloadDigest: approvalRecord.digest
    })
    const executionTemplate = createPublicationExecutionPacket({
      runId,
      reviewRevision: state.reviewRevision,
      harness: preparation.value.harness,
      intent,
      approval,
      identity,
      markerKey
    })
    const packet = createPublicationPreflightPacket({ execution: executionTemplate })
    const packetRecord = await this.store.putArtifact(runId, "publication-preflight-packet", packet)

    await append({
      type: "publication_preflight_requested",
      stepId: "publication",
      attempt: 1,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [packetRecord.artifactId],
      payloadArtifactId: packetRecord.artifactId,
      payloadDigest: packetRecord.digest
    })

    const packetPath = await this.store.writeRunFile(
      runId,
      "publication-preflight-packet.json",
      `${JSON.stringify(packet, null, 2)}\n`
    )

    return { runId, packetPath, packetDigest: packet.packetDigest }
  }

  async authorizeAutomatedPublication(
    runId: string,
    intentDigest: string,
    markerKey: Uint8Array
  ): Promise<ApprovedPublication> {
    const state = await this.store.state(runId)

    if (!state.finalized || state.stale || state.publication.status !== "prepared") {
      throw new Error("Automated publication requires the fresh prepared intent")
    }

    const preparation = await this.latestEventArtifact<{
      intentArtifactId: string
      identityArtifactId: string
      trustPolicyArtifactId: string
      harness: "copilot" | "opencode"
      authorityMode: "interactive" | "automated"
    }>(runId, "publication_prepared")

    if (preparation.value.authorityMode !== "automated") {
      throw new Error("Prepared publication is not authorized for automated mode")
    }

    const intentRecord = await this.store.getArtifact<PublicationIntent>(
      runId,
      preparation.value.intentArtifactId
    )
    const identityRecord = await this.store.getArtifact<PublicationIdentityArtifact>(
      runId,
      preparation.value.identityArtifactId
    )
    const policyRecord = await this.store.getArtifact<TrustedAutomationPolicy>(
      runId,
      preparation.value.trustPolicyArtifactId
    )
    const policy = parseTrustedAutomationPolicy(policyRecord.value)

    await this.assertAutomationPolicyCurrent(policy)
    const identityArtifact = parsePublicationIdentityArtifact(identityRecord.value)
    const identity = publicationIdentityFromArtifact(identityArtifact)
    const intent = intentRecord.value

    if (
      intent.intentDigest !== intentDigest ||
      policy.policyDigest !== identity.trustPolicyDigest
    ) {
      throw new Error("Automated authority does not match the prepared intent or identity")
    }

    const authorization = new PublicationGate().approve(intent, identity, policy)
    const authorizationPayload = {
      authority: "automation_policy" as const,
      policyDigest: policy.policyDigest,
      trustArtifactId: policy.trustArtifactId,
      authorizationArtifactId: authorization.authorizationArtifactId,
      publicationIdentityDigest: authorization.publicationIdentityDigest,
      intentDigest: authorization.intentDigest,
      payloadDigests: intent.actions.map((action) => action.payloadDigest),
      replayTokenDigest: authorization.replayTokenDigest
    }
    const policyAuthorizationDigest = canonicalDigest.json(
      "ev.publication-policy-authorization.v1",
      authorizationPayload
    )
    const authorizationRecord = await this.store.putArtifact(
      runId,
      "publication-policy-authorization",
      { ...authorizationPayload, policyAuthorizationDigest }
    )
    const append = this.appender(runId, state.reviewRevision)

    await append({
      type: "publication_policy_authorized",
      stepId: "publication",
      attempt: 1,
      artifactIds: [authorizationRecord.artifactId, policyRecord.artifactId],
      payloadArtifactId: authorizationRecord.artifactId,
      payloadDigest: authorizationRecord.digest
    })
    const executionTemplate = createPublicationExecutionPacket({
      runId,
      reviewRevision: state.reviewRevision,
      harness: preparation.value.harness,
      intent,
      approval: { approvalDigest: policyAuthorizationDigest },
      identity,
      markerKey
    })
    const packet = createPublicationPreflightPacket({ execution: executionTemplate })
    const packetRecord = await this.store.putArtifact(runId, "publication-preflight-packet", packet)

    await append({
      type: "publication_preflight_requested",
      stepId: "publication",
      attempt: 1,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [packetRecord.artifactId],
      payloadArtifactId: packetRecord.artifactId,
      payloadDigest: packetRecord.digest
    })
    const packetPath = await this.store.writeRunFile(
      runId,
      "publication-preflight-packet.json",
      `${JSON.stringify(packet, null, 2)}\n`
    )

    return { runId, packetPath, packetDigest: packet.packetDigest }
  }

  async submitPublication(
    runId: string,
    responseValue: unknown,
    currentAutomationPolicy?: TrustedAutomationPolicy
  ): Promise<PublicationSubmission> {
    const state = await this.store.state(runId)

    if (
      !state.finalized ||
      state.stale ||
      !["preflight_requested", "preflight_leased", "execution_requested"].includes(
        state.publication.status
      )
    ) {
      throw new Error("Publication submission requires a fresh active publication request")
    }

    const preparation = await this.latestEventArtifact<{
      identityArtifactId: string
      trustPolicyArtifactId: string
      authorityMode: "interactive" | "automated"
    }>(runId, "publication_prepared")

    if (preparation.value.authorityMode === "automated") {
      if (!currentAutomationPolicy) {
        throw new Error("Automated publication continuation requires the pinned automation policy")
      }

      const storedPolicy = await this.store.getArtifact<TrustedAutomationPolicy>(
        runId,
        preparation.value.trustPolicyArtifactId
      )
      const currentPolicy = assertAutomationPolicyContinuation(
        storedPolicy.value,
        currentAutomationPolicy
      )

      await this.assertAutomationPolicyCurrent(currentPolicy)

      currentAutomationPolicy = currentPolicy
    }

    const identityRecord = await this.store.getArtifact<PublicationIdentityArtifact>(
      runId,
      preparation.value.identityArtifactId
    )
    const identity = publicationIdentityFromArtifact(
      parsePublicationIdentityArtifact(identityRecord.value)
    )
    const markerTrust = currentAutomationPolicy
      ? {
          acceptedMarkerKeyIds: currentAutomationPolicy.acceptedMarkerKeyIds,
          retiredMarkerKeyIds: currentAutomationPolicy.retiredMarkerKeyIds
        }
      : { acceptedMarkerKeyIds: [identity.markerKeyId], retiredMarkerKeyIds: [] }

    if (["preflight_requested", "preflight_leased"].includes(state.publication.status)) {
      return this.submitPublicationPreflight(
        runId,
        responseValue,
        identity.expectedActorUuid,
        markerTrust
      )
    }

    return this.submitPublicationExecution(runId, responseValue, identity.expectedActorUuid)
  }

  async resumePublication(
    runId: string,
    currentAutomationPolicy?: TrustedAutomationPolicy
  ): Promise<ResumedPublication> {
    const state = await this.store.state(runId)

    if (state.publication.status !== "preflight_validated" || state.stale) {
      throw new Error("Publication transition recovery requires a validated fresh preflight")
    }

    const preparation = await this.latestEventArtifact<{
      identityArtifactId: string
      trustPolicyArtifactId: string
      authorityMode: "interactive" | "automated"
    }>(runId, "publication_prepared")

    if (preparation.value.authorityMode === "automated") {
      if (!currentAutomationPolicy) {
        throw new Error("Automated publication resume requires the pinned automation policy")
      }

      const storedPolicy = await this.store.getArtifact<TrustedAutomationPolicy>(
        runId,
        preparation.value.trustPolicyArtifactId
      )
      const currentPolicy = assertAutomationPolicyContinuation(
        storedPolicy.value,
        currentAutomationPolicy
      )

      await this.assertAutomationPolicyCurrent(currentPolicy)

      currentAutomationPolicy = currentPolicy
    }

    const packetRecord = await this.latestEventArtifact<PublicationPreflightPacket>(
      runId,
      "publication_preflight_requested"
    )
    const packet = publicationPreflightPacketSchema.parse(packetRecord.value)
    const responseRecord = await this.latestEventArtifact<PublicationPreflightResponse>(
      runId,
      "publication_preflight_completed"
    )
    const leaseRecord = await this.latestEventArtifact<unknown>(runId, "publication_lease_acquired")
    const identityRecord = await this.store.getArtifact<PublicationIdentityArtifact>(
      runId,
      preparation.value.identityArtifactId
    )
    const identity = publicationIdentityFromArtifact(
      parsePublicationIdentityArtifact(identityRecord.value)
    )
    const response = validatePublicationPreflightResponse(
      packet,
      responseRecord.value,
      identity.expectedActorUuid,
      currentAutomationPolicy
        ? {
            acceptedMarkerKeyIds: currentAutomationPolicy.acceptedMarkerKeyIds,
            retiredMarkerKeyIds: currentAutomationPolicy.retiredMarkerKeyIds
          }
        : { acceptedMarkerKeyIds: [identity.markerKeyId], retiredMarkerKeyIds: [] }
    )
    const append = this.appender(runId, state.reviewRevision)

    if (new Date(response.lease.expiresAt) <= new Date()) {
      await append({
        type: "publication_partial",
        stepId: "publication",
        attempt: packet.attemptEpoch,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [responseRecord.artifactId],
        payloadArtifactId: responseRecord.artifactId,
        payloadDigest: responseRecord.digest
      })
      const renewed = renewPublicationPreflightPacket(
        packet,
        packet.completedPublicationKeys,
        packet.mode
      )
      const renewedRecord = await this.store.putArtifact(
        runId,
        "publication-preflight-packet",
        renewed
      )

      await append({
        type: "publication_preflight_requested",
        stepId: "publication",
        attempt: renewed.attemptEpoch,
        attemptEpoch: renewed.attemptEpoch,
        artifactIds: [renewedRecord.artifactId],
        payloadArtifactId: renewedRecord.artifactId,
        payloadDigest: renewedRecord.digest
      })
      const packetPath = await this.store.writeRunFile(
        runId,
        "publication-preflight-packet.json",
        `${JSON.stringify(renewed, null, 2)}\n`
      )

      return { packetPath, packetDigest: renewed.packetDigest, kind: "preflight" }
    }

    const completedKeys = [...packet.completedPublicationKeys]
    const relevantObservations = response.actionObservations.filter(
      (observation) => !completedKeys.includes(observation.publicationKey)
    )

    for (const observation of relevantObservations.filter(
      (item) => item.state === "adopted" || item.state === "ambiguous"
    )) {
      const eventType =
        observation.state === "adopted"
          ? "publication_action_adopted"
          : "publication_action_unknown"
      const priorEvent = [...(await this.store.events(runId))]
        .reverse()
        .find(
          (event) =>
            event.type === eventType &&
            event.subcheckId === observation.publicationKey &&
            event.attemptEpoch === packet.attemptEpoch
        )

      if (priorEvent) {
        if (!priorEvent.artifactIds.includes(responseRecord.artifactId)) {
          throw new Error("Recovered publication observation differs from the recorded response")
        }

        if (observation.state === "adopted") {
          completedKeys.push(observation.publicationKey)
        }

        continue
      }

      const observationRecord = await this.store.putArtifact(
        runId,
        "publication-action-result",
        observation
      )

      await append({
        type: eventType,
        stepId: "publication",
        subcheckId: observation.publicationKey,
        attempt: packet.attemptEpoch,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [observationRecord.artifactId, responseRecord.artifactId],
        payloadArtifactId: observationRecord.artifactId,
        payloadDigest: observationRecord.digest
      })

      if (observation.state === "adopted") {
        completedKeys.push(observation.publicationKey)
      }
    }

    if (relevantObservations.some((observation) => observation.state === "ambiguous")) {
      const recovered = await this.finishPublicationAttempt({
        runId,
        packet,
        responseDigest: response.responseDigest,
        completedKeys,
        state: "partial",
        nextMode: "recovery_scan_only",
        leaseRecordId: leaseRecord.artifactId
      })
      const packetPath = recovered.recoveryPacketPath

      if (!packetPath) {
        throw new Error("Recovered ambiguous publication did not emit a recovery preflight")
      }

      return {
        packetPath,
        packetDigest: (
          await this.latestEventArtifact<PublicationPreflightPacket>(
            runId,
            "publication_preflight_requested"
          )
        ).value.packetDigest,
        kind: "preflight"
      }
    }

    if (completedKeys.length === packet.actions.length) {
      await this.finishPublicationAttempt({
        runId,
        packet,
        responseDigest: response.responseDigest,
        completedKeys,
        state: "completed",
        leaseRecordId: leaseRecord.artifactId
      })

      return { kind: "completed" }
    }

    const execution = createLeaseBoundExecutionPacket(packet, response)
    const executionRecord = await this.store.putArtifact(
      runId,
      "publication-execution-packet",
      execution
    )

    await append({
      type: "publication_requested",
      stepId: "publication",
      attempt: execution.attemptEpoch,
      attemptEpoch: execution.attemptEpoch,
      artifactIds: [executionRecord.artifactId, responseRecord.artifactId],
      payloadArtifactId: executionRecord.artifactId,
      payloadDigest: executionRecord.digest
    })
    const action = execution.actions[0]

    if (!action) {
      throw new Error("Recovered publication execution omitted its action")
    }

    await append({
      type: "publication_action_started",
      stepId: "publication",
      subcheckId: action.publicationKey,
      attempt: execution.attemptEpoch,
      attemptEpoch: execution.attemptEpoch,
      artifactIds: [executionRecord.artifactId],
      payloadArtifactId: executionRecord.artifactId,
      payloadDigest: executionRecord.digest
    })
    const packetPath = await this.store.writeRunFile(
      runId,
      "publication-execution-packet.json",
      `${JSON.stringify(execution, null, 2)}\n`
    )

    return { packetPath, packetDigest: execution.packetDigest, kind: "execution" }
  }

  private async submitPublicationPreflight(
    runId: string,
    responseValue: unknown,
    expectedActorUuid: string,
    markerTrust: { acceptedMarkerKeyIds: string[]; retiredMarkerKeyIds: string[] }
  ): Promise<PublicationSubmission> {
    const state = await this.store.state(runId)
    const packetRecord = await this.latestEventArtifact<PublicationPreflightPacket>(
      runId,
      "publication_preflight_requested"
    )
    const packet = publicationPreflightPacketSchema.parse(packetRecord.value)
    const response = validatePublicationPreflightResponse(
      packet,
      responseValue,
      expectedActorUuid,
      markerTrust
    )
    const responseRecord = await this.store.putArtifact(
      runId,
      "publication-preflight-response",
      response
    )
    const leaseRecord = await this.store.putArtifact(runId, "publication-lease-attestation", {
      ...response.lease,
      preflightPacketDigest: packet.packetDigest,
      preflightResponseDigest: response.responseDigest
    })
    const append = this.appender(runId, state.reviewRevision)

    if (state.publication.status === "preflight_requested") {
      await append({
        type: "publication_lease_acquired",
        stepId: "publication",
        attempt: packet.attemptEpoch,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [leaseRecord.artifactId, responseRecord.artifactId],
        payloadArtifactId: leaseRecord.artifactId,
        payloadDigest: leaseRecord.digest
      })
    } else {
      const leaseEvent = [...(await this.store.events(runId))]
        .reverse()
        .find((event) => event.type === "publication_lease_acquired")

      if (!leaseEvent?.artifactIds.includes(responseRecord.artifactId)) {
        throw new Error(
          "Publication preflight resubmission differs from the recorded lease response"
        )
      }
    }

    await append({
      type: "publication_preflight_completed",
      stepId: "publication",
      attempt: packet.attemptEpoch,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [responseRecord.artifactId],
      payloadArtifactId: responseRecord.artifactId,
      payloadDigest: responseRecord.digest
    })

    const newlyAdopted = response.actionObservations.filter(
      (observation) =>
        observation.state === "adopted" &&
        !packet.completedPublicationKeys.includes(observation.publicationKey)
    )

    for (const observation of newlyAdopted) {
      const resultRecord = await this.store.putArtifact(
        runId,
        "publication-action-result",
        observation
      )

      await append({
        type: "publication_action_adopted",
        stepId: "publication",
        subcheckId: observation.publicationKey,
        attempt: packet.attemptEpoch,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [resultRecord.artifactId, responseRecord.artifactId],
        payloadArtifactId: resultRecord.artifactId,
        payloadDigest: resultRecord.digest
      })
    }

    const completedKeys = [
      ...new Set([
        ...packet.completedPublicationKeys,
        ...newlyAdopted.map((item) => item.publicationKey)
      ])
    ]
    const ambiguous = response.actionObservations.filter(
      (observation) =>
        observation.state === "ambiguous" && !completedKeys.includes(observation.publicationKey)
    )

    if (ambiguous.length) {
      for (const observation of ambiguous) {
        const record = await this.store.putArtifact(runId, "publication-action-result", observation)

        await append({
          type: "publication_action_unknown",
          stepId: "publication",
          subcheckId: observation.publicationKey,
          attempt: packet.attemptEpoch,
          attemptEpoch: packet.attemptEpoch,
          artifactIds: [record.artifactId, responseRecord.artifactId],
          payloadArtifactId: record.artifactId,
          payloadDigest: record.digest
        })
      }

      return this.finishPublicationAttempt({
        runId,
        packet,
        responseDigest: response.responseDigest,
        completedKeys,
        state: "partial",
        nextMode: "recovery_scan_only",
        leaseRecordId: leaseRecord.artifactId
      })
    }

    if (completedKeys.length === packet.actions.length) {
      return this.finishPublicationAttempt({
        runId,
        packet,
        responseDigest: response.responseDigest,
        completedKeys,
        state: "completed",
        leaseRecordId: leaseRecord.artifactId
      })
    }

    const executionPacket = createLeaseBoundExecutionPacket(packet, response)
    const executionRecord = await this.store.putArtifact(
      runId,
      "publication-execution-packet",
      executionPacket
    )

    await append({
      type: "publication_requested",
      stepId: "publication",
      attempt: packet.attemptEpoch,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [executionRecord.artifactId, leaseRecord.artifactId],
      payloadArtifactId: executionRecord.artifactId,
      payloadDigest: executionRecord.digest
    })
    const executionAction = executionPacket.actions[0]

    if (!executionAction) {
      throw new Error("Lease-bound publication packet omitted its action")
    }

    await append({
      type: "publication_action_started",
      stepId: "publication",
      subcheckId: executionAction.publicationKey,
      attempt: packet.attemptEpoch,
      attemptEpoch: packet.attemptEpoch,
      artifactIds: [executionRecord.artifactId],
      payloadArtifactId: executionRecord.artifactId,
      payloadDigest: executionRecord.digest
    })
    const packetPath = await this.store.writeRunFile(
      runId,
      "publication-execution-packet.json",
      `${JSON.stringify(executionPacket, null, 2)}\n`
    )
    const progress = {
      runId,
      reviewRevision: state.reviewRevision,
      state: "partial" as const,
      completedPublicationKeys: completedKeys,
      nextPacket: "execution",
      packetDigest: executionPacket.packetDigest
    }
    const resultPath = await this.store.writeRunFile(
      runId,
      "publication-result.json",
      `${JSON.stringify(progress, null, 2)}\n`
    )

    return { runId, state: "partial", resultPath, recoveryPacketPath: packetPath }
  }

  private async submitPublicationExecution(
    runId: string,
    responseValue: unknown,
    expectedActorUuid: string
  ): Promise<PublicationSubmission> {
    const state = await this.store.state(runId)
    const packetRecord = await this.latestEventArtifact<PublicationExecutionPacket>(
      runId,
      "publication_requested"
    )
    const packet = publicationExecutionPacketSchema.parse(packetRecord.value)
    const response = validatePublicationExecutionResponse(packet, responseValue, expectedActorUuid)
    const responseRecord = await this.store.putArtifact(
      runId,
      "publication-execution-response",
      response
    )
    const append = this.appender(runId, state.reviewRevision)
    const result = response.actionResults[0]

    if (!result || response.actionResults.length !== 1) {
      throw new Error("Lease-bound publication execution must return exactly one action")
    }

    const resultRecord = await this.store.putArtifact(runId, "publication-action-result", result)
    const type =
      result.state === "posted"
        ? "publication_comment_completed"
        : result.state === "adopted"
          ? "publication_action_adopted"
          : result.state === "unknown"
            ? "publication_action_unknown"
            : "publication_comment_blocked"
    const priorActionEvent = [...(await this.store.events(runId))]
      .reverse()
      .find(
        (event) =>
          event.stepId === "publication" &&
          event.subcheckId === result.publicationKey &&
          event.attemptEpoch === packet.attemptEpoch &&
          [
            "publication_comment_completed",
            "publication_action_adopted",
            "publication_action_unknown",
            "publication_comment_blocked"
          ].includes(event.type)
      )

    if (priorActionEvent) {
      if (!priorActionEvent.artifactIds.includes(responseRecord.artifactId)) {
        throw new Error(
          "Publication execution resubmission differs from the recorded action result"
        )
      }
    } else {
      await append({
        type,
        stepId: "publication",
        subcheckId: result.publicationKey,
        attempt: packet.attemptEpoch,
        attemptEpoch: packet.attemptEpoch,
        artifactIds: [resultRecord.artifactId, responseRecord.artifactId],
        payloadArtifactId: resultRecord.artifactId,
        payloadDigest: resultRecord.digest
      })
    }

    const preflightRecord = await this.latestEventArtifact<PublicationPreflightPacket>(
      runId,
      "publication_preflight_requested"
    )
    const leaseRecord = await this.latestEventArtifact<unknown>(runId, "publication_lease_acquired")
    const preflightResponseRecord = await this.latestEventArtifact<PublicationPreflightResponse>(
      runId,
      "publication_preflight_completed"
    )
    const preflight = publicationPreflightPacketSchema.parse(preflightRecord.value)
    const completedKeys = [
      ...new Set([
        ...preflight.completedPublicationKeys,
        ...preflightResponseRecord.value.actionObservations
          .filter((observation) => observation.state === "adopted")
          .map((observation) => observation.publicationKey),
        ...(["posted", "adopted"].includes(result.state) ? [result.publicationKey] : [])
      ])
    ]
    const resultState =
      completedKeys.length === preflight.actions.length
        ? "completed"
        : result.state === "blocked"
          ? "failed"
          : "partial"

    return this.finishPublicationAttempt({
      runId,
      packet: preflight,
      responseDigest: response.responseDigest,
      completedKeys,
      state: resultState,
      ...(resultState === "partial"
        ? { nextMode: result.state === "unknown" ? "recovery_scan_only" : "create_or_adopt" }
        : {}),
      leaseRecordId: leaseRecord.artifactId
    })
  }

  private async finishPublicationAttempt(input: {
    runId: string
    packet: PublicationPreflightPacket
    responseDigest: string
    completedKeys: string[]
    state: "completed" | "partial" | "failed"
    nextMode?: "create_or_adopt" | "recovery_scan_only"
    leaseRecordId: string
  }): Promise<PublicationSubmission> {
    const state = await this.store.state(input.runId)
    const append = this.appender(input.runId, state.reviewRevision)
    const priorRelease = [...(await this.store.events(input.runId))]
      .reverse()
      .find(
        (event) =>
          event.type === "publication_lease_released" &&
          event.attemptEpoch === input.packet.attemptEpoch
      )

    if (priorRelease?.payloadArtifactId) {
      const priorReleaseArtifact = await this.store.getArtifact<{ responseDigest: string }>(
        input.runId,
        priorRelease.payloadArtifactId
      )

      if (priorReleaseArtifact.value.responseDigest !== input.responseDigest) {
        throw new Error("Publication retry differs from the recorded lease release")
      }
    } else {
      const releaseRecord = await this.store.putArtifact(input.runId, "publication-lease-release", {
        packetDigest: input.packet.packetDigest,
        responseDigest: input.responseDigest,
        releasedAt: new Date().toISOString()
      })

      await append({
        type: "publication_lease_released",
        stepId: "publication",
        attempt: input.packet.attemptEpoch,
        attemptEpoch: input.packet.attemptEpoch,
        artifactIds: [input.leaseRecordId, releaseRecord.artifactId],
        payloadArtifactId: releaseRecord.artifactId,
        payloadDigest: releaseRecord.digest
      })
    }

    const summary = {
      runId: input.runId,
      reviewRevision: state.reviewRevision,
      intentDigest: input.packet.intentDigest,
      packetDigest: input.packet.packetDigest,
      state: input.state,
      completedPublicationKeys: input.completedKeys,
      responseDigest: input.responseDigest
    }
    const summaryRecord = await this.store.putArtifact(input.runId, "publication-result", summary)

    await append({
      type:
        input.state === "completed"
          ? "publication_completed"
          : input.state === "partial"
            ? "publication_partial"
            : "publication_failed",
      stepId: "publication",
      attempt: input.packet.attemptEpoch,
      attemptEpoch: input.packet.attemptEpoch,
      artifactIds: [summaryRecord.artifactId],
      payloadArtifactId: summaryRecord.artifactId,
      payloadDigest: summaryRecord.digest
    })
    const resultPath = await this.store.writeRunFile(
      input.runId,
      "publication-result.json",
      `${JSON.stringify(summary, null, 2)}\n`
    )
    let recoveryPacketPath: string | undefined

    if (input.nextMode) {
      const nextPacket = renewPublicationPreflightPacket(
        input.packet,
        input.completedKeys,
        input.nextMode
      )
      const nextRecord = await this.store.putArtifact(
        input.runId,
        "publication-preflight-packet",
        nextPacket
      )

      await append({
        type: "publication_preflight_requested",
        stepId: "publication",
        attempt: nextPacket.attemptEpoch,
        attemptEpoch: nextPacket.attemptEpoch,
        artifactIds: [nextRecord.artifactId],
        payloadArtifactId: nextRecord.artifactId,
        payloadDigest: nextRecord.digest
      })
      recoveryPacketPath = await this.store.writeRunFile(
        input.runId,
        "publication-preflight-packet.json",
        `${JSON.stringify(nextPacket, null, 2)}\n`
      )
    }

    return {
      runId: input.runId,
      state: input.state,
      resultPath,
      ...(recoveryPacketPath ? { recoveryPacketPath } : {})
    }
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
    automationPolicy?: TrustedAutomationPolicy
    prepare: () => PreparedReview | Promise<PreparedReview>
  }): Promise<ReviewResult | PreparedHarnessReview> {
    const runId = input.runId ?? randomUUID()
    const config = await loadConfig(this.repositoryRoot)
    const append = this.appender(runId, 1)

    if (input.automationPolicy) {
      await this.assertAutomationPolicyCurrent(input.automationPolicy)
    }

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
    let automationPolicyArtifactId: string | undefined

    if (input.automationPolicy) {
      const policy = parseTrustedAutomationPolicy(input.automationPolicy)
      const policyRecord = await this.store.putArtifact(runId, "automation-policy", policy)

      automationPolicyArtifactId = policyRecord.artifactId
      await append({
        type: "automation_policy_loaded",
        stepId: "bootstrap",
        attempt: 1,
        artifactIds: [policyRecord.artifactId],
        payloadArtifactId: policyRecord.artifactId,
        payloadDigest: policyRecord.digest
      })
    }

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
      jiraIssueArtifactIds: jiraIssueRecords.map((artifact) => artifact.artifactId),
      ...(automationPolicyArtifactId ? { automationPolicyArtifactId } : {})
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

  private async assertAutomationPolicyCurrent(policy: TrustedAutomationPolicy): Promise<void> {
    assertAutomationAuthorityReady(policy)
    await this.qualificationHistory.assertPolicyBinding(policy.qualification)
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

  private async latestEventArtifact<T>(
    runId: string,
    eventType: RunEventType
  ): Promise<{ artifactId: string; digest: string; value: T }> {
    const event = [...(await this.store.events(runId))]
      .reverse()
      .find((item) => item.type === eventType)

    if (!event?.payloadArtifactId) {
      throw new Error(`No committed ${eventType} artifact exists`)
    }

    const artifact = await this.store.getArtifact<T>(runId, event.payloadArtifactId)

    return { artifactId: artifact.artifactId, digest: artifact.digest, value: artifact.value }
  }

  private async prepareFindingCorrection(input: {
    runId: string
    findingId: string
    destination: PublicationIntent["destination"]
    headSha: string
    titleDigest: string
    reviewRevision: number
    identity: PublicationIdentity
    evidenceDigests: string[]
  }): Promise<PublicationIntent> {
    const events = await this.store.events(input.runId)
    const challenge = [...events]
      .reverse()
      .find(
        (event) =>
          event.type === "challenge_received" &&
          event.subcheckId === input.findingId &&
          event.reviewRevision < input.reviewRevision
      )

    if (!challenge) {
      throw new Error("Corrective publication requires a recorded challenge for the finding")
    }

    const currentReview = this.parseStoredReview(
      JSON.parse(await readFile(path.join(this.store.runDir(input.runId), "review.json"), "utf8"))
    )

    const currentFinding = currentReview.findings.find((finding) => finding.id === input.findingId)

    const priorPreparationEvent = [...events]
      .reverse()
      .find(
        (event) =>
          event.type === "publication_prepared" && event.reviewRevision < input.reviewRevision
      )

    if (!priorPreparationEvent?.payloadArtifactId) {
      throw new Error("Corrective reply cannot resolve the prior publication intent")
    }

    const priorPreparation = await this.store.getArtifact<{ intentArtifactId: string }>(
      input.runId,
      priorPreparationEvent.payloadArtifactId
    )
    const priorIntent = await this.store.getArtifact<PublicationIntent>(
      input.runId,
      priorPreparation.value.intentArtifactId
    )
    const priorAction = priorIntent.value.actions.find(
      (action) => action.findingId === input.findingId && action.kind === "inline_create"
    )

    if (!priorAction) {
      throw new Error("Corrective reply cannot resolve the prior published finding action")
    }

    const priorRenderEvent = [...events]
      .reverse()
      .find(
        (event) =>
          event.type === "step_succeeded" &&
          event.stepId === "render_and_quality" &&
          event.reviewRevision < input.reviewRevision
      )

    if (!priorRenderEvent?.payloadArtifactId) {
      throw new Error("Corrective reply cannot resolve the prior finalized review")
    }

    const priorRender = await this.store.getArtifact<{ result: ReviewResult }>(
      input.runId,
      priorRenderEvent.payloadArtifactId
    )
    const priorFinding = priorRender.value.result.findings.find(
      (finding) => finding.id === input.findingId
    )

    if (!priorFinding) {
      throw new Error("Corrective reply cannot resolve the prior finalized finding")
    }

    const remoteEvent = [...events]
      .reverse()
      .find(
        (event) =>
          event.reviewRevision < input.reviewRevision &&
          event.subcheckId === priorAction.publicationKey &&
          ["publication_comment_completed", "publication_action_adopted"].includes(event.type)
      )

    if (!remoteEvent?.payloadArtifactId) {
      throw new Error("Corrective reply requires a durable prior remote comment result")
    }

    const remoteResult = await this.store.getArtifact<{
      remoteComment?: { id: string }
    }>(input.runId, remoteEvent.payloadArtifactId)
    const remoteCommentId = remoteResult.value.remoteComment?.id

    if (!remoteCommentId) {
      throw new Error("Corrective reply prior result does not contain a remote comment ID")
    }

    const correctionKind = currentFinding ? "corrected" : "withdrawn"
    const correctedComment = currentFinding
      ? serializeComment(renderFindingComment(currentFinding))
      : undefined

    if (correctedComment === priorAction.body) {
      throw new Error("Challenge revalidation confirmed the published finding without changes")
    }

    const explanation = currentFinding
      ? `Fresh independent revalidation after the recorded reviewer challenge keeps the finding but changes its published content. The corrected finding is:\n\n${correctedComment}`
      : "Fresh independent revalidation after the recorded reviewer challenge no longer supports the original finding."
    const currentFindingDigest = currentFinding
      ? canonicalDigest.json("ev.corrected-finding.v1", currentFinding)
      : undefined

    return prepareCorrectionIntent({
      destination: input.destination,
      headSha: input.headSha,
      titleDigest: input.titleDigest,
      reviewRevision: input.reviewRevision,
      identity: input.identity,
      prior: {
        findingId: input.findingId,
        publicationKey: priorAction.publicationKey,
        payloadDigest: priorAction.payloadDigest,
        remoteCommentId
      },
      correctionKind,
      explanation,
      evidenceDigests: [
        ...input.evidenceDigests,
        priorRender.digest,
        ...(currentFindingDigest ? [currentFindingDigest] : [])
      ]
    })
  }

  private parseStoredReview(value: unknown): ReviewResult {
    const schema = z
      .object({
        runId: z.string().min(1),
        source: z.string().min(1),
        scopeDigest: z.string().min(1),
        baseSha: z.string().optional(),
        headSha: z.string().min(7),
        intent: z.string(),
        findings: z.array(verifiedFindingSchema),
        checks: z.array(
          z.object({
            status: z.string(),
            command: z.string().optional(),
            reason: z.string()
          })
        ),
        coverage: z.object({
          total: z.number().int().nonnegative(),
          inspected: z.number().int().nonnegative(),
          excluded: z.number().int().nonnegative(),
          unsupported: z.number().int().nonnegative(),
          dimensions: z.number().int().nonnegative()
        }),
        limitations: z.array(z.string()),
        reviewDigest: z.string().length(64)
      })
      .strict()
    const review = schema.parse(value)
    const { reviewDigest, ...base } = review

    if (reviewDigest !== canonicalDigest.json("ev.review.v1", base)) {
      throw new Error("Stored review digest mismatch")
    }

    return {
      runId: review.runId,
      source: review.source,
      scopeDigest: review.scopeDigest,
      ...(review.baseSha ? { baseSha: review.baseSha } : {}),
      headSha: review.headSha,
      intent: review.intent,
      findings: review.findings,
      checks: review.checks.map((check) => ({
        status: check.status,
        reason: check.reason,
        ...(check.command ? { command: check.command } : {})
      })),
      coverage: review.coverage,
      limitations: review.limitations,
      reviewDigest: review.reviewDigest
    }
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
