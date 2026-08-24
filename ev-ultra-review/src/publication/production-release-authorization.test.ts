import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  assertProductionReleaseBinding,
  loadProductionReleaseAuthorization,
  productionReleaseAuthorizationDigest
} from "./production-release-authorization.js"

const now = Date.now()
const authorization = {
  schemaVersion: 1 as const,
  kind: "production_release_authorization" as const,
  authorizationId: "release-2026-08",
  operatorId: "release-operator",
  automationPolicyDigest: "a".repeat(64),
  qualificationDigest: "b".repeat(64),
  harness: "copilot" as const,
  allowedDestinations: [{ workspace: "example", repository: "service" }],
  issuedAt: new Date(now - 60_000).toISOString(),
  expiresAt: new Date(now + 24 * 60 * 60_000).toISOString()
}

describe("production release authorization", () => {
  it("loads only an owner-only outside-worktree file matching a separate pin", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-release-root-"))
    const worktree = path.join(root, "repository")
    const file = path.join(root, "release.json")

    await mkdir(worktree)
    await writeFile(file, JSON.stringify(authorization), { mode: 0o600 })
    const loaded = await loadProductionReleaseAuthorization({
      file,
      repositoryRoot: worktree,
      pinnedDigest: productionReleaseAuthorizationDigest(authorization)
    })

    expect(loaded.authorizationDigest).toBe(productionReleaseAuthorizationDigest(authorization))
    await chmod(file, 0o644)
    await expect(
      loadProductionReleaseAuthorization({
        file,
        repositoryRoot: worktree,
        pinnedDigest: productionReleaseAuthorizationDigest(authorization)
      })
    ).rejects.toThrow("owner-only")
  })

  it("binds the grant to the policy, qualification, harness, and destination", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-release-binding-"))
    const worktree = path.join(root, "repository")
    const file = path.join(root, "release.json")

    await mkdir(worktree)
    await writeFile(file, JSON.stringify(authorization), { mode: 0o600 })
    const loaded = await loadProductionReleaseAuthorization({
      file,
      repositoryRoot: worktree,
      pinnedDigest: productionReleaseAuthorizationDigest(authorization)
    })
    const policy = {
      policyDigest: authorization.automationPolicyDigest,
      qualification: {
        harness: authorization.harness,
        qualificationDigest: authorization.qualificationDigest
      },
      allowedDestinations: [
        { workspace: "example", repository: "service", environment: "production" as const }
      ]
    }

    expect(() => assertProductionReleaseBinding(policy, loaded)).not.toThrow()
    expect(() =>
      assertProductionReleaseBinding({ ...policy, policyDigest: "c".repeat(64) }, loaded)
    ).toThrow("not bound")
  })
})
