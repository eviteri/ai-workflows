export const EVENT_TYPES = [
  "bootstrap_planned",
  "automation_policy_loaded",
  "jira_title_decided",
  "run_planned",
  "run_resumed",
  "lease_acquired",
  "lease_expired",
  "step_started",
  "model_invocation_started",
  "model_invocation_completed",
  "transition_rejected",
  "artifact_rejected",
  "artifact_accepted",
  "evidence_requested",
  "evidence_fulfilled",
  "feedback_issued",
  "step_succeeded",
  "step_failed",
  "step_blocked",
  "challenge_received",
  "challenge_dispositioned",
  "jira_refreshed",
  "downstream_invalidated",
  "downstream_revalidated",
  "ledger_recovered",
  "run_finalized",
  "run_cancelled",
  "run_stale",
  "publication_prepared",
  "publication_preflight_requested",
  "publication_preflight_completed",
  "publication_requested",
  "publication_approved",
  "publication_policy_authorized",
  "publication_lease_acquired",
  "publication_lease_released",
  "publication_action_started",
  "publication_action_adopted",
  "publication_action_unknown",
  "publication_comment_completed",
  "publication_comment_blocked",
  "publication_completed",
  "publication_partial",
  "publication_failed"
] as const

export type RunEventType = (typeof EVENT_TYPES)[number]

export interface RunEvent {
  schemaVersion: 1
  workflowVersion: string
  runId: string
  sequence: number
  reviewRevision: number
  stepId: string
  subcheckId?: string
  planItemId?: string
  attempt: number
  attemptEpoch: number
  fencingToken: string
  type: RunEventType
  timestamp: string
  payloadArtifactId?: string
  artifactIds: string[]
  payloadDigest: string
  previousEventDigest: string
  eventDigest: string
  validationErrors?: string[]
}

export type NewRunEvent = Omit<
  RunEvent,
  | "schemaVersion"
  | "workflowVersion"
  | "sequence"
  | "timestamp"
  | "previousEventDigest"
  | "eventDigest"
>
