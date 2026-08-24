import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { canonicalDigest } from "../security/canonical-digest.js"
import { REQUIRED_HOST_CAPABILITIES } from "./host-qualification.js"
import { QualificationHistory } from "./qualification-history.js"

const reportAt = (
  qualifiedAt: string,
  status: "contract_ready" | "non_production_live_qualified" = "contract_ready"
) => {
  const base = {
    schemaVersion: 1 as const,
    kind: "host_qualification_report" as const,
    harness: "copilot" as const,
    status,
    liveProductionQualification: "not_claimed" as const,
    requestDigest: canonicalDigest.json("ev.test-request.v1", { qualifiedAt }),
    responseDigest: canonicalDigest.json("ev.test-response.v1", { qualifiedAt, status }),
    capabilityBindings: REQUIRED_HOST_CAPABILITIES.map((capabilityId) => ({
      capabilityId,
      capabilityName: `installed-${capabilityId}`,
      probeMode:
        status === "contract_ready"
          ? ("synthetic_contract" as const)
          : ("non_production_live" as const),
      evidenceDigest: canonicalDigest.json("ev.test-evidence.v1", {
        qualifiedAt,
        capabilityId
      })
    })),
    leaseProviderId: "shared-lease",
    qualifiedAt,
    requalifyAfter: new Date(new Date(qualifiedAt).getTime() + 30 * 24 * 60 * 60_000).toISOString()
  }

  return {
    ...base,
    qualificationDigest: canonicalDigest.json("ev.host-qualification-report.v1", base)
  }
}

describe("qualification history", () => {
  it("records an idempotent digest chain and reports current, due, and expired states", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-qualification-history-"))
    const history = new QualificationHistory(root)
    const report = reportAt("2026-08-01T00:00:00.000Z")
    const first = await history.record(report, new Date("2026-08-01T00:01:00Z"))
    const duplicate = await history.record(report, new Date("2026-08-01T00:02:00Z"))

    expect(first.entry.sequence).toBe(1)
    expect(duplicate.entry.entryDigest).toBe(first.entry.entryDigest)
    expect((await readFile(first.historyPath, "utf8")).trim().split("\n")).toHaveLength(1)
    await expect(
      history.status("copilot", new Date("2026-08-10T00:00:00Z"))
    ).resolves.toMatchObject({ state: "current" })
    await expect(
      history.status("copilot", new Date("2026-08-27T00:00:00Z"))
    ).resolves.toMatchObject({ state: "due_soon", daysRemaining: 4 })
    await expect(
      history.status("copilot", new Date("2026-09-01T00:00:00Z"))
    ).resolves.toMatchObject({ state: "expired" })
  })

  it("enforces the required level and detects history editing", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-qualification-tamper-"))
    const history = new QualificationHistory(root)
    const recorded = await history.record(
      reportAt("2026-08-01T00:00:00.000Z"),
      new Date("2026-08-01T00:01:00Z")
    )

    await expect(
      history.assertCurrent(
        "copilot",
        "non_production_live_qualified",
        new Date("2026-08-10T00:00:00Z")
      )
    ).rejects.toThrow("required")
    const entry = JSON.parse((await readFile(recorded.historyPath, "utf8")).trim()) as Record<
      string,
      unknown
    >

    await writeFile(
      recorded.historyPath,
      `${JSON.stringify({ ...entry, recordedAt: "2026-08-02T00:00:00.000Z" })}\n`
    )
    await expect(history.status("copilot", new Date("2026-08-10T00:00:00Z"))).rejects.toThrow(
      "digest chain"
    )
  })

  it("requires a policy to pin the current report for the same harness", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-qualification-binding-"))
    const history = new QualificationHistory(root)
    const report = reportAt("2026-08-01T00:00:00.000Z")

    await history.record(report)
    await expect(
      history.assertPolicyBinding(
        {
          harness: "copilot",
          requiredLevel: "contract_ready",
          qualificationDigest: report.qualificationDigest
        },
        new Date("2026-08-10T00:00:00Z")
      )
    ).resolves.toMatchObject({ state: "current" })
    await expect(
      history.assertPolicyBinding(
        {
          harness: "copilot",
          requiredLevel: "contract_ready",
          qualificationDigest: "f".repeat(64)
        },
        new Date("2026-08-10T00:00:00Z")
      )
    ).rejects.toThrow("current recorded qualification")
    await expect(
      history.assertPolicyBinding(
        {
          harness: "opencode",
          requiredLevel: "contract_ready",
          qualificationDigest: report.qualificationDigest
        },
        new Date("2026-08-10T00:00:00Z")
      )
    ).rejects.toThrow("requalification is required")
  })
})
