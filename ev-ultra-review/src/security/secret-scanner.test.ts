import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { scanReleaseSecrets, SECRET_SCANNER_VERSION } from "./secret-scanner.js"

const policy = {
  schemaVersion: 1 as const,
  kind: "secret_scan_policy" as const,
  scannerVersion: SECRET_SCANNER_VERSION,
  maxFileBytes: 100_000,
  includePaths: ["release"],
  excludedDirectoryNames: ["ignored"],
  excludedFileSuffixes: [".map"],
  allowlist: []
}

describe("release secret scanner", () => {
  it("detects exact canaries without persisting their plaintext", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-secret-scan-"))
    const canary = ["ghp", "0123456789abcdefghijklmnop"].join("_")

    await mkdir(path.join(root, "release"))
    await writeFile(path.join(root, "release", "payload.json"), JSON.stringify({ token: canary }))
    const report = await scanReleaseSecrets({ repositoryRoot: root, policy })

    expect(report).toMatchObject({ status: "failed", scannedFiles: 1 })
    expect(report.findings).toHaveLength(1)
    expect(JSON.stringify(report)).not.toContain(canary)
  })

  it("detects a high-entropy credential assignment through the pinned entropy rule", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-secret-entropy-"))
    const canary = ["aB3dE5fG7hJ9kL2mN4pQ6rS8tV0xY1z"].join("")

    await mkdir(path.join(root, "release"))
    await writeFile(path.join(root, "release", "environment.txt"), `client_secret=${canary}\n`)
    const report = await scanReleaseSecrets({ repositoryRoot: root, policy })

    expect(report.findings.map((finding) => finding.ruleId)).toContain("high_entropy_credential")
    expect(JSON.stringify(report)).not.toContain(canary)
  })

  it("passes clean files and fails closed on binary content", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-secret-clean-"))

    await mkdir(path.join(root, "release"))
    await writeFile(path.join(root, "release", "clean.txt"), "credential-free evidence\n")
    await expect(scanReleaseSecrets({ repositoryRoot: root, policy })).resolves.toMatchObject({
      status: "passed",
      scannedFiles: 1
    })
    await writeFile(path.join(root, "release", "binary.bin"), Buffer.from([0, 1, 2]))
    await expect(scanReleaseSecrets({ repositoryRoot: root, policy })).rejects.toThrow("binary")
  })

  it("fails closed on symlinked and oversized release inputs", async () => {
    const symlinkRoot = await mkdtemp(path.join(os.tmpdir(), "ev-secret-symlink-"))

    await mkdir(path.join(symlinkRoot, "release"))
    await writeFile(path.join(symlinkRoot, "outside.txt"), "outside\n")
    await symlink("../outside.txt", path.join(symlinkRoot, "release", "linked.txt"))
    await expect(scanReleaseSecrets({ repositoryRoot: symlinkRoot, policy })).rejects.toThrow(
      "symlink"
    )

    const sizeRoot = await mkdtemp(path.join(os.tmpdir(), "ev-secret-size-"))

    await mkdir(path.join(sizeRoot, "release"))
    await writeFile(path.join(sizeRoot, "release", "large.txt"), "x".repeat(101))
    await expect(
      scanReleaseSecrets({
        repositoryRoot: sizeRoot,
        policy: { ...policy, maxFileBytes: 100 }
      })
    ).rejects.toThrow("size limit")
  })

  it("rejects stale reviewed allowlist entries", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-secret-allowlist-"))

    await mkdir(path.join(root, "release"))
    await writeFile(path.join(root, "release", "clean.txt"), "clean\n")
    await expect(
      scanReleaseSecrets({
        repositoryRoot: root,
        policy: {
          ...policy,
          allowlist: [
            {
              id: "stale-canary",
              path: "release/clean.txt",
              ruleId: "authorization_header",
              valueDigest: "a".repeat(64),
              rationale: "Previously reviewed synthetic canary.",
              reviewedBy: "security-owner"
            }
          ]
        }
      })
    ).rejects.toThrow("unobserved")
  })
})
