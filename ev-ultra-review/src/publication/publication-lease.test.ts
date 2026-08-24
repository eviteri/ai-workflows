import { describe, expect, it } from "vitest"
import {
  InMemoryTestLeaseProvider,
  runPublicationLeaseProviderConformance,
  type PublicationLease,
  type PublicationLeaseProvider
} from "./publication-lease.js"

describe("publication lease provider conformance", () => {
  it("proves exclusion, renewal, release, and monotonically fenced reacquisition", async () => {
    const result = await runPublicationLeaseProviderConformance(new InMemoryTestLeaseProvider())

    expect(result.checks).toEqual([
      "ownership",
      "mutual_exclusion",
      "renewal",
      "release",
      "stale_fence_rejection"
    ])
    expect(BigInt(result.secondFencingToken)).toBeGreaterThan(BigInt(result.firstFencingToken))
  })

  it("rejects a provider that grants the same key concurrently", async () => {
    let counter = 0
    const leases = new Map<string, PublicationLease>()
    const broken: PublicationLeaseProvider = {
      acquire: async (key, ownerId) => {
        counter += 1
        const lease = {
          key,
          ownerId,
          fencingToken: String(counter),
          acquiredAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          providerAttestationArtifactId: `broken-${counter}`
        }

        leases.set(`${key}:${ownerId}`, lease)

        return lease
      },
      renew: async (lease) => lease,
      isHeld: async (lease) => leases.has(`${lease.key}:${lease.ownerId}`),
      release: async (lease) => {
        leases.delete(`${lease.key}:${lease.ownerId}`)
      }
    }

    await expect(runPublicationLeaseProviderConformance(broken)).rejects.toThrow(
      "concurrent ownership"
    )
  })
})
