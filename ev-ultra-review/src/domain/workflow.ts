export const WORKFLOW_VERSION = "1.0.0"
export const STAGES = [
  "preflight_scope",
  "acquire_and_profile",
  "coverage_and_context",
  "analyze",
  "verify_and_check",
  "reconcile",
  "render_and_quality",
  "finalize"
] as const

export type StageId = (typeof STAGES)[number]

export type StepOutcome =
  "pending" | "running" | "succeeded" | "failed" | "blocked" | "not_applicable"

export interface StageState {
  id: StageId
  outcome: StepOutcome
  attempt: number
  artifactIds: string[]
  errors: string[]
}

export interface ReviewState {
  runId: string
  reviewRevision: number
  bootstrap: "pending" | "planned" | "title_decided" | "run_planned"
  stages: Record<StageId, StageState>
  finalized: boolean
  stale: boolean
  cancelled: boolean
  publication: {
    status:
      | "none"
      | "prepared"
      | "approved"
      | "preflight_requested"
      | "preflight_leased"
      | "preflight_validated"
      | "execution_requested"
      | "completed"
      | "partial"
      | "failed"
    completedActions: number
    adoptedActions: number
    unknownActions: number
    blockedActions: number
  }
  lastSequence: number
  lastEventDigest: string
}

export const initialState = (runId: string): ReviewState => {
  const stages = {} as Record<StageId, StageState>

  for (const id of STAGES) {
    stages[id] = { id, outcome: "pending", attempt: 0, artifactIds: [], errors: [] }
  }

  return {
    runId,
    reviewRevision: 1,
    bootstrap: "pending",
    stages,
    finalized: false,
    stale: false,
    cancelled: false,
    publication: {
      status: "none",
      completedActions: 0,
      adoptedActions: 0,
      unknownActions: 0,
      blockedActions: 0
    },
    lastSequence: 0,
    lastEventDigest: "GENESIS"
  }
}
