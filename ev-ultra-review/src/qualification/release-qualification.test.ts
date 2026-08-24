import { describe, expect, it } from "vitest"
import { canonicalDigest } from "../security/canonical-digest.js"
import type { SecretScanReport } from "../security/secret-scanner.js"
import {
  createDeterministicQualificationManifest,
  createReleaseQualificationManifest
} from "./release-qualification.js"

const secretScan = (): SecretScanReport => {
  const base = {
    schemaVersion: 1 as const,
    kind: "secret_scan_report" as const,
    scannerVersion: "1.1.0",
    policyDigest: "a".repeat(64),
    status: "passed" as const,
    scannedFiles: 2,
    scannedBytes: 20,
    contentDigest: "b".repeat(64),
    findings: []
  }

  return {
    ...base,
    reportDigest: canonicalDigest.json("ev.secret-scan-report.v1", base)
  }
}

describe("release qualification", () => {
  it("binds deterministic outputs, release contents, package, and current host evidence", () => {
    const summary = {
      schemaVersion: 1 as const,
      evalRunId: "123e4567-e89b-42d3-a456-426614174000",
      preliminary: true as const,
      deterministicQualification: "passed" as const,
      liveModelQualification: "not_run" as const,
      passed: 1,
      failed: 0,
      scenarios: 1,
      resultDirectory: "/tmp/eval"
    }
    const deterministic = createDeterministicQualificationManifest({
      summary,
      deterministicScenarioDigest: "c".repeat(64),
      scenarioResults: '{"status":"passed"}\n',
      stepIntegrity: "[]\n",
      secretScan: secretScan()
    })
    const manifest = createReleaseQualificationManifest({
      ownerId: "release-owner",
      requiredLevel: "contract_ready",
      qualification: {
        harness: "copilot",
        state: "current",
        checkedAt: "2026-08-24T00:00:00.000Z",
        report: {
          schemaVersion: 1,
          kind: "host_qualification_report",
          harness: "copilot",
          status: "contract_ready",
          liveProductionQualification: "not_claimed",
          requestDigest: "d".repeat(64),
          responseDigest: "e".repeat(64),
          capabilityBindings: [],
          leaseProviderId: "lease",
          qualifiedAt: "2026-08-24T00:00:00.000Z",
          requalifyAfter: "2026-09-24T00:00:00.000Z",
          qualificationDigest: "f".repeat(64)
        }
      },
      deterministicManifest: deterministic,
      releaseSecretScan: secretScan(),
      packageManifest: { version: "test" },
      now: new Date("2026-08-24T00:00:00.000Z")
    })

    expect(manifest).toMatchObject({
      status: "contract_ready",
      productionAuthorized: false,
      liveModelQualification: "not_run"
    })
    expect(manifest.manifestDigest).toMatch(/^[a-f0-9]{64}$/u)
  })
})
