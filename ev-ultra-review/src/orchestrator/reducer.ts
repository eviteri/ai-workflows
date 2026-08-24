import { STAGES, initialState, type ReviewState, type StageId } from "../domain/workflow.js"
import { EVENT_TYPES, type RunEvent } from "../domain/events.js"

export class InvalidTransition extends Error {
  override name = "InvalidTransition"
}

const stageFor = (id: string): StageId | undefined => STAGES.find((stage) => stage === id)

const predecessorsSucceeded = (state: ReviewState, stage: StageId): boolean =>
  STAGES.slice(0, STAGES.indexOf(stage)).every((id) => state.stages[id].outcome === "succeeded")

export const reduceEvent = (state: ReviewState, event: RunEvent): ReviewState => {
  if (!EVENT_TYPES.includes(event.type)) {
    throw new InvalidTransition(`Unknown event ${event.type}`)
  }

  if (
    event.runId !== state.runId ||
    event.reviewRevision !== state.reviewRevision ||
    event.sequence !== state.lastSequence + 1 ||
    event.previousEventDigest !== state.lastEventDigest
  ) {
    throw new InvalidTransition("Event identity, revision, sequence, or chain mismatch")
  }

  const next = structuredClone(state)
  const stage = stageFor(event.stepId)

  switch (event.type) {
    case "bootstrap_planned":
      if (next.bootstrap !== "pending" || event.sequence !== 1) {
        throw new InvalidTransition("Bootstrap must be first")
      }

      next.bootstrap = "planned"
      break
    case "jira_title_decided":
      if (next.bootstrap !== "planned") {
        throw new InvalidTransition("Title decision requires bootstrap plan")
      }

      next.bootstrap = "title_decided"
      break
    case "run_planned":
      if (next.bootstrap !== "title_decided") {
        throw new InvalidTransition("Run plan requires title decision")
      }

      next.bootstrap = "run_planned"
      break

    case "step_started": {
      if (!stage || next.bootstrap !== "run_planned" || !predecessorsSucceeded(next, stage)) {
        throw new InvalidTransition("Stage predecessors incomplete")
      }

      const current = next.stages[stage]

      if (!(
        current.outcome === "pending" ||
        current.outcome === "failed" ||
        current.outcome === "blocked"
      )) {
        throw new InvalidTransition("Stage cannot start")
      }

      current.outcome = "running"
      current.attempt = event.attempt
      break
    }

    case "step_succeeded": {
      if (!stage || next.stages[stage].outcome !== "running" || event.artifactIds.length === 0) {
        throw new InvalidTransition("Successful stage requires running state and artifacts")
      }

      next.stages[stage].outcome = "succeeded"
      next.stages[stage].artifactIds = [...event.artifactIds]
      break
    }

    case "step_failed":
      if (!stage || next.stages[stage].outcome !== "running") {
        throw new InvalidTransition("Only running stage can fail")
      } else {
        next.stages[stage].outcome = "failed"
      }

      break
    case "step_blocked":
      if (!stage || !["running", "failed"].includes(next.stages[stage].outcome)) {
        throw new InvalidTransition("Stage cannot block")
      } else {
        next.stages[stage].outcome = "blocked"
      }

      break
    case "run_finalized":
      if (!STAGES.every((id) => next.stages[id].outcome === "succeeded") || stage !== "finalize") {
        throw new InvalidTransition("All stages must succeed before finalization")
      } else {
        next.finalized = true
      }

      break
    case "run_stale":
      next.stale = true
      next.finalized = false
      break
    case "run_cancelled":
      next.cancelled = true
      break
    case "challenge_received":
      if (!next.finalized) {
        throw new InvalidTransition("Challenge requires finalized revision")
      }

      next.reviewRevision += 1
      next.finalized = false
      break
    case "jira_refreshed":
      if (!next.finalized && !STAGES.some((id) => next.stages[id].outcome === "blocked")) {
        throw new InvalidTransition("Jira refresh requires finalized or blocked prior work")
      }

      next.reviewRevision += 1
      next.finalized = false
      break
    case "downstream_invalidated":
      if (next.finalized || next.reviewRevision <= 1) {
        throw new InvalidTransition("Downstream invalidation requires a challenged revision")
      }

      for (const id of STAGES.slice(
        event.stepId === "refresh-jira" ? 0 : STAGES.indexOf("verify_and_check")
      )) {
        next.stages[id] = { id, outcome: "pending", attempt: 0, artifactIds: [], errors: [] }
      }

      break
    case "downstream_revalidated":
      if (!next.finalized) {
        throw new InvalidTransition("Downstream revalidation requires a finalized revision")
      }

      break
    default:
      break
  }

  next.lastSequence = event.sequence
  next.lastEventDigest = event.eventDigest

  return next
}

export const replay = (runId: string, events: RunEvent[]): ReviewState =>
  events.reduce(reduceEvent, initialState(runId))
