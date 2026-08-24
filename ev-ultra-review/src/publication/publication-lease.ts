import { randomUUID } from "node:crypto"

export interface PublicationLease {
  key: string
  ownerId: string
  fencingToken: string
  acquiredAt: string
  expiresAt: string
  providerAttestationArtifactId: string
}

export interface PublicationLeaseProvider {
  acquire(key: string, ownerId: string, timeoutMs: number): Promise<PublicationLease>
  renew(lease: PublicationLease): Promise<PublicationLease>
  isHeld(lease: PublicationLease): Promise<boolean>
  release(lease: PublicationLease): Promise<void>
}

export class InMemoryTestLeaseProvider implements PublicationLeaseProvider {
  private readonly held = new Map<string, PublicationLease>()
  private counter = 0

  async acquire(key: string, ownerId: string, _timeoutMs: number): Promise<PublicationLease> {
    const current = this.held.get(key)

    if (current && new Date(current.expiresAt) > new Date()) {
      throw new Error("Publication lease unavailable")
    }

    if (current) {
      this.held.delete(key)
    }

    this.counter += 1
    const lease = {
      key,
      ownerId,
      fencingToken: String(this.counter),
      acquiredAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      providerAttestationArtifactId: `test-${this.counter}`
    }

    this.held.set(key, lease)

    return lease
  }

  async renew(lease: PublicationLease): Promise<PublicationLease> {
    if (!(await this.isHeld(lease))) {
      throw new Error("Publication lease lost")
    }

    const renewed = { ...lease, expiresAt: new Date(Date.now() + 60_000).toISOString() }

    this.held.set(lease.key, renewed)

    return renewed
  }

  async isHeld(lease: PublicationLease): Promise<boolean> {
    return (
      this.held.get(lease.key)?.fencingToken === lease.fencingToken &&
      new Date(lease.expiresAt) > new Date()
    )
  }

  async release(lease: PublicationLease): Promise<void> {
    if (await this.isHeld(lease)) {
      this.held.delete(lease.key)
    }
  }
}

export interface LeaseConformanceResult {
  checks: string[]
  firstFencingToken: string
  secondFencingToken: string
}

export const runPublicationLeaseProviderConformance = async (
  provider: PublicationLeaseProvider
): Promise<LeaseConformanceResult> => {
  const key = `ev-conformance/${randomUUID()}`
  const first = await provider.acquire(key, "owner-1", 1_000)
  const checks: string[] = []

  if (!(await provider.isHeld(first))) {
    throw new Error("Lease provider failed immediate ownership assertion")
  }

  checks.push("ownership")
  const collision = await Promise.allSettled([
    provider.acquire(key, "owner-2", 1),
    provider.acquire(key, "owner-3", 1)
  ])

  if (collision.some((result) => result.status === "fulfilled")) {
    throw new Error("Lease provider allowed concurrent ownership")
  }

  checks.push("mutual_exclusion")
  const renewed = await provider.renew(first)

  if (
    renewed.fencingToken !== first.fencingToken ||
    !(await provider.isHeld(renewed)) ||
    new Date(renewed.expiresAt) < new Date(first.expiresAt)
  ) {
    throw new Error("Lease provider renewal changed ownership or shortened the lease")
  }

  checks.push("renewal")
  await provider.release(renewed)

  if (await provider.isHeld(renewed)) {
    throw new Error("Lease provider did not release ownership")
  }

  checks.push("release")
  const second = await provider.acquire(key, "owner-2", 1_000)

  if (
    second.fencingToken === first.fencingToken ||
    !/^\d+$/u.test(first.fencingToken) ||
    !/^\d+$/u.test(second.fencingToken) ||
    BigInt(second.fencingToken) <= BigInt(first.fencingToken)
  ) {
    throw new Error("Lease provider fencing tokens are not monotonically increasing")
  }

  await provider.release(first)

  if (!(await provider.isHeld(second))) {
    throw new Error("Stale lease release removed the current fenced owner")
  }

  checks.push("stale_fence_rejection")
  await provider.release(second)

  return {
    checks,
    firstFencingToken: first.fencingToken,
    secondFencingToken: second.fencingToken
  }
}
