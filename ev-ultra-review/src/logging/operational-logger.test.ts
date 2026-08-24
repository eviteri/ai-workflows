import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { OperationalLogger, authoritativeMetrics } from "./operational-logger.js"
import type { RunEvent } from "../domain/events.js"

describe("operational logger", () => {
  it("writes redacted JSONL records without retaining a detected secret", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-logger-"))
    const logger = new OperationalLogger(root)

    await logger.log({
      level: "warn",
      code: "provider_blocked",
      message: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz"
    })
    const output = await readFile(path.join(root, "logs.jsonl"), "utf8")

    expect(output).toContain("[REDACTED]")
    expect(output).not.toContain("abcdefghijklmnopqrstuvwxyz")
  })

  it("rebuilds exactly one authoritative metric per qualifying ledger event", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-metrics-"))
    const logger = new OperationalLogger(root)
    const event = {
      schemaVersion: 1,
      workflowVersion: "1.0.0",
      runId: "run",
      sequence: 1,
      reviewRevision: 1,
      stepId: "analyze",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "fence",
      type: "step_succeeded",
      timestamp: "2026-08-23T12:00:00.000Z",
      artifactIds: ["artifact"],
      payloadDigest: "digest",
      previousEventDigest: "GENESIS",
      eventDigest: "event"
    } satisfies RunEvent

    await logger.reconcileMetrics([event])
    await logger.reconcileMetrics([event])
    const lines = (await readFile(path.join(root, "metrics.jsonl"), "utf8")).trim().split("\n")

    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      metricId: "ev_review_stage_outcome_total",
      sequence: 1
    })
  })

  it("records allowlisted posting, unknown, and publication-block outcomes", () => {
    const base = {
      schemaVersion: 1 as const,
      workflowVersion: "1.0.0",
      runId: "run",
      reviewRevision: 1,
      stepId: "publication",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "fence",
      timestamp: "2026-08-23T12:00:00.000Z",
      artifactIds: ["artifact"],
      payloadDigest: "digest"
    }
    const events: RunEvent[] = [
      {
        ...base,
        sequence: 1,
        type: "publication_action_started",
        previousEventDigest: "GENESIS",
        eventDigest: "event-1"
      },
      {
        ...base,
        sequence: 2,
        type: "publication_action_unknown",
        previousEventDigest: "event-1",
        eventDigest: "event-2"
      },
      {
        ...base,
        sequence: 3,
        type: "publication_partial",
        previousEventDigest: "event-2",
        eventDigest: "event-3"
      }
    ]
    const metrics = authoritativeMetrics(events)

    expect(metrics.map((metric) => [metric.metricId, metric.dimensions])).toEqual([
      ["ev_review_publication_action_total", { status: "posting" }],
      ["ev_review_publication_action_total", { status: "unknown" }],
      ["ev_review_publication_block_total", { reason: "partial" }]
    ])
  })
})
