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

  it("rejects renewal loss and non-monotonic fencing faults", async () => {
    class RenewalLossProvider extends InMemoryTestLeaseProvider {
      override async renew(lease: PublicationLease): Promise<PublicationLease> {
        return { ...lease, fencingToken: `${lease.fencingToken}-changed` }
      }
    }

    class ReusedFenceProvider extends InMemoryTestLeaseProvider {
      private firstToken: string | undefined

      override async acquire(
        key: string,
        ownerId: string,
        timeoutMs: number
      ): Promise<PublicationLease> {
        const lease = await super.acquire(key, ownerId, timeoutMs)

        this.firstToken ??= lease.fencingToken

        return { ...lease, fencingToken: this.firstToken }
      }
    }

    await expect(runPublicationLeaseProviderConformance(new RenewalLossProvider())).rejects.toThrow(
      "renewal"
    )
    await expect(runPublicationLeaseProviderConformance(new ReusedFenceProvider())).rejects.toThrow(
      "fencing"
    )
  })
})
