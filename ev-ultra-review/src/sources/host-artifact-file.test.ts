import { chmod, mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { createJiraIssueHostArtifact } from "../domain/host-artifact.js"
import {
  readHostArtifactFile,
  readOwnerOnlyJsonFile,
  readOwnerOnlySecretFile,
  writeHostArtifactFile
} from "./host-artifact-file.js"

const provenance = {
  harness: "copilot" as const,
  capabilityName: "existing-jira-skill",
  invocationId: "invocation-1",
  capturedAt: "2026-08-23T12:00:00.000Z"
}

describe("host artifact file handoff", () => {
  it("reads and validates a regular JSON artifact file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-host-artifact-"))
    const file = path.join(root, "jira.json")
    const artifact = createJiraIssueHostArtifact(
      {
        id: "10001",
        key: "PROJ-123",
        fields: {},
        documentFormat: "adf",
        completeness: "complete"
      },
      provenance
    )

    await writeFile(file, JSON.stringify(artifact))

    await expect(readHostArtifactFile("jira.json", root)).resolves.toEqual(artifact)
  })

  it("rejects malformed JSON before it crosses the workflow boundary", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-host-artifact-invalid-"))

    await writeFile(path.join(root, "invalid.json"), "not-json")

    await expect(readHostArtifactFile("invalid.json", root)).rejects.toThrow("not valid JSON")
  })

  it("never overwrites an existing handoff file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-host-artifact-output-"))
    const artifact = createJiraIssueHostArtifact(
      {
        id: "10001",
        key: "PROJ-123",
        fields: {},
        documentFormat: "adf",
        completeness: "complete"
      },
      provenance
    )

    await writeHostArtifactFile("artifact.json", artifact, root)

    await expect(writeHostArtifactFile("artifact.json", artifact, root)).rejects.toMatchObject({
      code: "EEXIST"
    })
  })

  it("does not follow a symlink across the handoff boundary", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-host-artifact-link-"))

    await writeFile(path.join(root, "target.json"), "{}")
    await symlink(path.join(root, "target.json"), path.join(root, "link.json"))

    await expect(readHostArtifactFile("link.json", root)).rejects.toThrow("non-symlink")
  })

  it("reads marker keys only from owner-only regular files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-marker-key-"))
    const file = path.join(root, "marker.key")

    await writeFile(file, Buffer.alloc(32, 7))
    await chmod(file, 0o644)
    await expect(readOwnerOnlySecretFile(file)).rejects.toThrow("owner-only")
    await chmod(file, 0o600)
    await expect(readOwnerOnlySecretFile(file)).resolves.toEqual(Buffer.alloc(32, 7))
  })

  it("reads trust policies only from owner-only regular files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-trust-policy-"))
    const file = path.join(root, "policy.json")

    await writeFile(file, JSON.stringify({ schemaVersion: 1 }))
    await chmod(file, 0o644)
    await expect(readOwnerOnlyJsonFile(file)).rejects.toThrow("owner-only")
    await chmod(file, 0o600)
    await expect(readOwnerOnlyJsonFile(file)).resolves.toEqual({ schemaVersion: 1 })
  })
})
