import { describe, expect, it } from "vitest"
import { initialState, STAGES } from "../domain/workflow.js"
import { reduceEvent, InvalidTransition } from "./reducer.js"
import type { RunEvent, RunEventType } from "../domain/events.js"

const event = (
  sequence: number,
  previousEventDigest: string,
  type: RunEventType,
  stepId: string,
  artifactIds: string[] = [],
  reviewRevision = 1
): RunEvent => ({
  schemaVersion: 1,
  workflowVersion: "1.0.0",
  runId: "r",
  sequence,
  reviewRevision,
  stepId,
  attempt: 1,
  attemptEpoch: 1,
  fencingToken: "f",
  type,
  timestamp: new Date(0).toISOString(),
  artifactIds,
  payloadDigest: "d",
  previousEventDigest,
  eventDigest: `e${sequence}`
})

describe("workflow reducer", () => {
  it("rejects stage work before bootstrap and predecessor completion", () => {
    expect(() =>
      reduceEvent(initialState("r"), event(1, "GENESIS", "step_started", "preflight_scope"))
    ).toThrow(InvalidTransition)
    let state = reduceEvent(
      initialState("r"),
      event(1, "GENESIS", "bootstrap_planned", "bootstrap", ["a"])
    )

    state = reduceEvent(state, event(2, "e1", "jira_title_decided", "bootstrap", ["b"]))
    state = reduceEvent(state, event(3, "e2", "run_planned", "bootstrap", ["c"]))
    expect(() => reduceEvent(state, event(4, "e3", "step_started", "analyze"))).toThrow(
      /predecessors/
    )
  })
  it("requires an artifact to succeed a running stage", () => {
    let state = reduceEvent(
      initialState("r"),
      event(1, "GENESIS", "bootstrap_planned", "bootstrap", ["a"])
    )

    state = reduceEvent(state, event(2, "e1", "jira_title_decided", "bootstrap", ["b"]))
    state = reduceEvent(state, event(3, "e2", "run_planned", "bootstrap", ["c"]))
    state = reduceEvent(state, event(4, "e3", "step_started", STAGES[0]))
    expect(() => reduceEvent(state, event(5, "e4", "step_succeeded", STAGES[0]))).toThrow(
      /artifacts/
    )
  })

  it("increments a Jira refresh revision and invalidates every stage", () => {
    const state = initialState("r")

    state.bootstrap = "run_planned"
    state.finalized = true
    state.lastSequence = 10
    state.lastEventDigest = "e10"

    for (const id of STAGES) {
      state.stages[id] = { id, outcome: "succeeded", attempt: 1, artifactIds: [id], errors: [] }
    }

    let next = reduceEvent(state, event(11, "e10", "jira_refreshed", "refresh-jira", ["j"]))

    expect(next.reviewRevision).toBe(2)
    expect(next.finalized).toBe(false)
    next = reduceEvent(next, event(12, "e11", "downstream_invalidated", "refresh-jira", ["j"], 2))
    expect(STAGES.every((id) => next.stages[id].outcome === "pending")).toBe(true)
  })

  it("enforces durable publication preparation, approval, request, and completion order", () => {
    let state = initialState("r")

    state.bootstrap = "run_planned"
    state.finalized = true
    state.lastSequence = 10
    state.lastEventDigest = "e10"

    expect(() =>
      reduceEvent(state, event(11, "e10", "publication_approved", "publication", ["a"]))
    ).toThrow("prepared intent")

    state = reduceEvent(state, event(11, "e10", "publication_prepared", "publication", ["intent"]))
    state = reduceEvent(
      state,
      event(12, "e11", "publication_approved", "publication", ["approval"])
    )
    state = reduceEvent(
      state,
      event(13, "e12", "publication_preflight_requested", "publication", ["scan"])
    )
    state = reduceEvent(
      state,
      event(14, "e13", "publication_lease_acquired", "publication", ["lease"])
    )
    state = reduceEvent(
      state,
      event(15, "e14", "publication_preflight_completed", "publication", ["scan-result"])
    )
    state = reduceEvent(state, event(16, "e15", "publication_requested", "publication", ["packet"]))
    state = reduceEvent(
      state,
      event(17, "e16", "publication_comment_completed", "publication", ["remote"])
    )
    state = reduceEvent(state, event(18, "e17", "publication_completed", "publication", ["result"]))

    expect(state.publication).toMatchObject({ status: "completed", completedActions: 1 })
  })

  it("permits policy authorization only after publication preparation", () => {
    let state = initialState("r")

    state.bootstrap = "run_planned"
    state.finalized = true
    state.lastSequence = 10
    state.lastEventDigest = "e10"
    expect(() =>
      reduceEvent(
        state,
        event(11, "e10", "publication_policy_authorized", "publication", ["policy"])
      )
    ).toThrow("prepared intent")
    state = reduceEvent(state, event(11, "e10", "publication_prepared", "publication", ["intent"]))
    state = reduceEvent(
      state,
      event(12, "e11", "publication_policy_authorized", "publication", ["policy"])
    )

    expect(state.publication.status).toBe("approved")
  })
})
