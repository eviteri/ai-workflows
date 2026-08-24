import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  automationPolicyDigest,
  loadExplicitAutomationPolicy,
  parseTrustedAutomationPolicy
} from "./automation-policy.js"

const policy = {
  schemaVersion: 1 as const,
  kind: "automation_policy" as const,
  allowedDestinations: [{ workspace: "example", repository: "service" }],
  allowedActions: ["bitbucket.pr.comment.inline.issue" as const],
  publicationLeaseProviderId: "qualified-lease",
  identityBrokerCapabilityName: "credential-broker",
  bitbucketCredentialHandleId: "bitbucket-handle",
  markerKeyHandleId: "marker-handle",
  expectedActorUuid: "actor",
  markerKeyId: "active-key",
  acceptedMarkerKeyIds: ["active-key", "prior-key"],
  retiredMarkerKeyIds: ["retired-key"],
  protectedBaseRefs: ["refs/heads/main"],
  trustArtifactId: "operator-policy"
}

describe("automation policy", () => {
  it("loads an owner-only outside-worktree policy matching a separate pin", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-policy-root-"))
    const worktree = path.join(root, "repository")
    const file = path.join(root, "policy.json")

    await mkdir(worktree)
    await writeFile(file, JSON.stringify(policy), { mode: 0o600 })

    await expect(
      loadExplicitAutomationPolicy({
        file,
        repositoryRoot: worktree,
        pinnedDigest: automationPolicyDigest(policy)
      })
    ).resolves.toMatchObject({ policyDigest: automationPolicyDigest(policy) })
  })

  it("rejects worktree, permission, pin, and key-rotation trust failures", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-policy-deny-"))
    const inside = path.join(root, "inside.json")
    const outside = path.join(os.tmpdir(), `ev-policy-${Date.now()}.json`)

    await writeFile(inside, JSON.stringify(policy), { mode: 0o600 })
    await writeFile(outside, JSON.stringify(policy), { mode: 0o644 })
    await expect(
      loadExplicitAutomationPolicy({
        file: inside,
        repositoryRoot: root,
        pinnedDigest: automationPolicyDigest(policy)
      })
    ).rejects.toThrow("outside")
    await expect(
      loadExplicitAutomationPolicy({
        file: outside,
        repositoryRoot: root,
        pinnedDigest: automationPolicyDigest(policy)
      })
    ).rejects.toThrow("owner-only")
    await chmod(outside, 0o600)
    await expect(
      loadExplicitAutomationPolicy({
        file: outside,
        repositoryRoot: root,
        pinnedDigest: "0".repeat(64)
      })
    ).rejects.toThrow("pinned")
  })

  it("recomputes the digest for typed callers instead of trusting its shape", () => {
    const loaded = {
      ...policy,
      source: "explicit_cli_path" as const,
      canonicalPathDigest: "a".repeat(64),
      policyDigest: automationPolicyDigest(policy)
    }

    expect(parseTrustedAutomationPolicy(loaded)).toEqual(loaded)
    expect(() =>
      parseTrustedAutomationPolicy({
        ...loaded,
        expectedActorUuid: "substituted-actor"
      })
    ).toThrow("self-consistent")
  })
})
