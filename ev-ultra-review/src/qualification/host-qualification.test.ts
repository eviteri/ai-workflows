import { describe, expect, it } from "vitest"
import { canonicalDigest } from "../security/canonical-digest.js"
import {
  createHostQualificationRequest,
  REQUIRED_HOST_CAPABILITIES,
  validateHostQualificationResponse
} from "./host-qualification.js"

const responseFor = (
  request: ReturnType<typeof createHostQualificationRequest>,
  mode: "synthetic_contract" | "non_production_live"
) => ({
  schemaVersion: 1 as const,
  kind: "host_qualification_response" as const,
  requestDigest: request.requestDigest,
  harness: request.harness,
  capturedAt: "2026-08-24T12:05:00.000Z",
  coordinatorCapabilityName: "ev-host-qualifier",
  coordinatorInvocationId: "qualification-1",
  capabilities: REQUIRED_HOST_CAPABILITIES.map((capabilityId, index) => ({
    capabilityId,
    capabilityName: `installed-${capabilityId}`,
    invocationId: `probe-${index}`,
    probeMode: mode,
    status: "passed" as const,
    credentialBoundary: "host_owned" as const,
    artifactId: `probe-artifact-${index}`,
    evidenceDigest: canonicalDigest.json("ev.test-probe.v1", { capabilityId }),
    ...(mode === "non_production_live" ? { nonProductionTarget: "EV-QUALIFICATION" } : {})
  })),
  leaseConformance: {
    providerId: "shared-test-lease",
    checks: [
      "ownership",
      "mutual_exclusion",
      "renewal",
      "release",
      "stale_fence_rejection"
    ] as const,
    firstFencingTokenDigest: "a".repeat(64),
    secondFencingTokenDigest: "b".repeat(64),
    evidenceArtifactId: "lease-conformance-artifact"
  }
})

describe("host qualification", () => {
  it("distinguishes synthetic contract readiness from non-production live qualification", () => {
    const request = createHostQualificationRequest("copilot", new Date("2026-08-24T12:00:00Z"))

    expect(
      validateHostQualificationResponse(
        request,
        responseFor(request, "synthetic_contract"),
        new Date("2026-08-24T12:10:00Z")
      )
    ).toMatchObject({ status: "contract_ready", liveProductionQualification: "not_claimed" })
    expect(
      validateHostQualificationResponse(
        request,
        responseFor(request, "non_production_live"),
        new Date("2026-08-24T12:10:00Z")
      )
    ).toMatchObject({
      status: "non_production_live_qualified",
      liveProductionQualification: "not_claimed"
    })
  })

  it("rejects missing capability, request drift, expiry, and credential-shaped fields", () => {
    const request = createHostQualificationRequest("opencode", new Date("2026-08-24T12:00:00Z"))
    const response = responseFor(request, "synthetic_contract")

    expect(() =>
      validateHostQualificationResponse(
        request,
        { ...response, capabilities: response.capabilities.slice(1) },
        new Date("2026-08-24T12:10:00Z")
      )
    ).toThrow()
    expect(() =>
      validateHostQualificationResponse(
        { ...request, harness: "copilot" },
        response,
        new Date("2026-08-24T12:10:00Z")
      )
    ).toThrow("digest")
    expect(() =>
      validateHostQualificationResponse(request, response, new Date("2026-08-24T13:00:00Z"))
    ).toThrow("expired")
    expect(() =>
      validateHostQualificationResponse(
        request,
        { ...response, accessToken: "forbidden" },
        new Date("2026-08-24T12:10:00Z")
      )
    ).toThrow()
  })
})
