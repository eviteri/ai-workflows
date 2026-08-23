export interface PublicationLease {
  key: string;
  ownerId: string;
  fencingToken: string;
  acquiredAt: string;
  expiresAt: string;
  providerAttestationArtifactId: string;
}

export interface PublicationLeaseProvider {
  acquire(key: string, ownerId: string, timeoutMs: number): Promise<PublicationLease>;
  renew(lease: PublicationLease): Promise<PublicationLease>;
  isHeld(lease: PublicationLease): Promise<boolean>;
  release(lease: PublicationLease): Promise<void>;
}

export class InMemoryTestLeaseProvider implements PublicationLeaseProvider {
  private readonly held = new Map<string, PublicationLease>();
  private counter = 0;

  async acquire(key: string, ownerId: string, _timeoutMs: number): Promise<PublicationLease> {
    if (this.held.has(key)) {
      throw new Error("Publication lease unavailable");
    }

    this.counter += 1;
    const lease = {
      key,
      ownerId,
      fencingToken: String(this.counter),
      acquiredAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      providerAttestationArtifactId: `test-${this.counter}`
    };

    this.held.set(key, lease);

    return lease;
  }

  async renew(lease: PublicationLease): Promise<PublicationLease> {
    if (!(await this.isHeld(lease))) {
      throw new Error("Publication lease lost");
    }

    const renewed = { ...lease, expiresAt: new Date(Date.now() + 60_000).toISOString() };

    this.held.set(lease.key, renewed);

    return renewed;
  }

  async isHeld(lease: PublicationLease): Promise<boolean> {
    return (
      this.held.get(lease.key)?.fencingToken === lease.fencingToken &&
      new Date(lease.expiresAt) > new Date()
    );
  }

  async release(lease: PublicationLease): Promise<void> {
    if (await this.isHeld(lease)) {
      this.held.delete(lease.key);
    }
  }
}
