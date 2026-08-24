import { appendFile, mkdir, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { redact } from "../security/redaction.js"
import type { RunEvent } from "../domain/events.js"
export const METRIC_IDS = [
  "ev_review_stage_outcome_total",
  "ev_review_stage_duration_ms",
  "ev_review_retry_total",
  "ev_review_scope_items_total",
  "ev_review_context_items_total",
  "ev_review_jira_total",
  "ev_review_dimension_total",
  "ev_review_candidate_total",
  "ev_review_finding_total",
  "ev_review_check_total",
  "ev_review_stale_total",
  "ev_review_publication_block_total",
  "ev_review_publication_action_total",
  "ev_review_model_usage_total"
] as const

export type MetricId = (typeof METRIC_IDS)[number]

const dimensionAllowlist = new Set([
  "stage",
  "outcome",
  "reason",
  "kind",
  "pack",
  "status",
  "severity",
  "validation",
  "marker",
  "leaseLoss"
])

export interface MetricEvent {
  schemaVersion: 1
  metricId: MetricId
  runId: string
  reviewRevision: number
  workflowVersion: string
  sequence: number
  stepId: string
  dimensions: Record<string, string>
  value: number
  artifactDigest: string
}

export class OperationalLogger {
  constructor(private readonly runDirectory: string) {}

  async log(value: {
    level: "debug" | "info" | "warn" | "error"
    code: string
    message: string
    sequence?: number
  }): Promise<void> {
    const cleaned = redact(value.message)

    await mkdir(this.runDirectory, { recursive: true, mode: 0o700 })
    await appendFile(
      path.join(this.runDirectory, "logs.jsonl"),
      `${JSON.stringify({ schemaVersion: 1, timestamp: new Date().toISOString(), ...value, message: cleaned.value, redacted: cleaned.changed })}\n`,
      { mode: 0o600 }
    )
  }

  async reconcileMetrics(events: RunEvent[]): Promise<MetricEvent[]> {
    const metrics = authoritativeMetrics(events)
    const destination = path.join(this.runDirectory, "metrics.jsonl")
    const temporary = `${destination}.${process.pid}.tmp`
    const content = metrics.map((item) => JSON.stringify(item)).join("\n")

    await mkdir(this.runDirectory, { recursive: true, mode: 0o700 })
    await writeFile(temporary, content ? `${content}\n` : "", { mode: 0o600 })
    await rename(temporary, destination)

    return metrics
  }
}

export const metric = (
  metricId: MetricId,
  event: RunEvent,
  dimensions: Record<string, string>,
  value = 1
): MetricEvent => {
  if (!METRIC_IDS.includes(metricId)) {
    throw new Error("Unknown metric ID")
  }

  for (const [key, item] of Object.entries(dimensions)) {
    if (!dimensionAllowlist.has(key)) {
      throw new Error(`High-cardinality or unknown metric dimension: ${key}`)
    }

    if (item.length > 64) {
      throw new Error(`Metric dimension is too large: ${key}`)
    }
  }

  return {
    schemaVersion: 1,
    metricId,
    runId: event.runId,
    reviewRevision: event.reviewRevision,
    workflowVersion: event.workflowVersion,
    sequence: event.sequence,
    stepId: event.stepId,
    dimensions,
    value,
    artifactDigest: event.payloadDigest
  }
}

export const authoritativeMetrics = (events: RunEvent[]): MetricEvent[] => {
  const metrics: MetricEvent[] = []

  for (const event of events) {
    if (
      event.type === "step_succeeded" ||
      event.type === "step_failed" ||
      event.type === "step_blocked"
    ) {
      metrics.push(
        metric("ev_review_stage_outcome_total", event, {
          stage: event.stepId,
          outcome: event.type.slice(5)
        })
      )
    }

    if (event.type === "feedback_issued") {
      metrics.push(metric("ev_review_retry_total", event, { reason: "correction" }))
    }

    if (event.type === "run_stale") {
      metrics.push(metric("ev_review_stale_total", event, { reason: "scope_or_remote_drift" }))
    }

    const publicationActionStatus: Partial<Record<RunEvent["type"], string>> = {
      publication_action_started: "posting",
      publication_comment_completed: "posted",
      publication_action_adopted: "adopted",
      publication_action_unknown: "unknown",
      publication_comment_blocked: "blocked"
    }
    const actionStatus = publicationActionStatus[event.type]

    if (actionStatus) {
      metrics.push(
        metric("ev_review_publication_action_total", event, {
          status: actionStatus
        })
      )
    }

    if (
      event.type === "publication_comment_blocked" ||
      event.type === "publication_partial" ||
      event.type === "publication_failed"
    ) {
      metrics.push(
        metric("ev_review_publication_block_total", event, {
          reason:
            event.type === "publication_comment_blocked"
              ? "action_blocked"
              : event.type === "publication_partial"
                ? "partial"
                : "failed"
        })
      )
    }
  }

  return metrics
}
