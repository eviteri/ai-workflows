import { execFile } from "node:child_process"
import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import {
  assertAutomationPolicyContinuation,
  automationPolicyDigest,
  loadExplicitAutomationPolicy,
  loadProtectedBaseAutomationPolicy,
  parseTrustedAutomationPolicy
} from "./automation-policy.js"

const execFileAsync = promisify(execFile)

const policy = {
  schemaVersion: 1 as const,
  kind: "automation_policy" as const,
  allowedDestinations: [
    { workspace: "example", repository: "service", environment: "non_production" as const }
  ],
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
  trustArtifactId: "operator-policy",
  qualification: {
    harness: "copilot" as const,
    requiredLevel: "non_production_live_qualified" as const,
    qualificationDigest: "1".repeat(64)
  }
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

  it("loads a policy from one exact protected-base commit and binds its locator", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-policy-git-"))

    await execFileAsync("git", ["init", "-b", "main", root])
    await execFileAsync("git", ["-C", root, "config", "user.email", "ev@example.test"])
    await execFileAsync("git", ["-C", root, "config", "user.name", "EV Test"])
    await mkdir(path.join(root, "config"))
    await writeFile(path.join(root, "config", "automation.json"), JSON.stringify(policy))
    await execFileAsync("git", ["-C", root, "add", "config/automation.json"])
    await execFileAsync("git", ["-C", root, "commit", "-m", "policy"])

    const loaded = await loadProtectedBaseAutomationPolicy({
      repositoryRoot: root,
      protectedBaseRef: "refs/heads/main",
      policyPath: "config/automation.json",
      pinnedDigest: automationPolicyDigest(policy)
    })

    expect(loaded).toMatchObject({
      source: "protected_base_revision",
      protectedBaseRef: "refs/heads/main",
      protectedBasePolicyPath: "config/automation.json"
    })
    expect(loaded.protectedBaseSha).toMatch(/^[a-f0-9]{40,64}$/u)
    expect(() => assertAutomationPolicyContinuation(loaded, loaded, "f".repeat(40))).toThrow(
      "drifted"
    )

    await writeFile(
      path.join(root, "config", "automation.json"),
      JSON.stringify({ ...policy, expectedActorUuid: "changed" })
    )
    expect(
      await loadProtectedBaseAutomationPolicy({
        repositoryRoot: root,
        protectedBaseRef: "refs/heads/main",
        policyPath: "config/automation.json",
        pinnedDigest: automationPolicyDigest(policy)
      })
    ).toMatchObject({ expectedActorUuid: "actor" })
  })

  it("fails closed when a continuation changes policy source, locator, base, or expiry", () => {
    const loaded = {
      ...policy,
      source: "explicit_cli_path" as const,
      canonicalPathDigest: "a".repeat(64),
      policyDigest: automationPolicyDigest(policy)
    }

    expect(assertAutomationPolicyContinuation(loaded, loaded)).toEqual(loaded)
    expect(() =>
      assertAutomationPolicyContinuation(loaded, {
        ...loaded,
        canonicalPathDigest: "b".repeat(64)
      })
    ).toThrow("drifted")

    const expiredInput = { ...policy, expiresAt: "2020-01-01T00:00:00.000Z" }
    const expired = {
      ...expiredInput,
      source: "explicit_cli_path" as const,
      canonicalPathDigest: "a".repeat(64),
      policyDigest: automationPolicyDigest(expiredInput)
    }

    expect(() => assertAutomationPolicyContinuation(expired, expired)).toThrow("expired")
  })
})
