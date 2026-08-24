import { execFile } from "node:child_process"
import { mkdtemp, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { LocalGitSource } from "./local-git.js"

const exec = promisify(execFile)

const git = async (root: string, args: string[]): Promise<string> =>
  (await exec("git", ["-C", root, ...args])).stdout.trim()

describe("LocalGitSource", () => {
  it("reads committed range files from the selected head instead of the checkout", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-local-git-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "snapshot@example.com"])
    await git(root, ["config", "user.name", "Snapshot"])
    await writeFile(path.join(root, "value.txt"), "base\n")
    await git(root, ["add", "value.txt"])
    await git(root, ["commit", "-m", "base"])
    const base = await git(root, ["rev-parse", "HEAD"])

    await git(root, ["checkout", "-b", "feature"])
    await writeFile(path.join(root, "value.txt"), "feature\n")
    await git(root, ["add", "value.txt"])
    await git(root, ["commit", "-m", "feature"])
    const head = await git(root, ["rev-parse", "HEAD"])

    await git(root, ["checkout", base])
    const snapshot = await new LocalGitSource().collect(root, {
      kind: "range",
      range: `${base}...${head}`
    })

    expect(Buffer.from(snapshot.files[0]?.bytesBase64url ?? "", "base64url").toString("utf8")).toBe(
      "feature\n"
    )
    expect(snapshot.headSha).toBe(head)
  }, 15_000)

  it("records a working-tree identity manifest and never follows symlinks", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-working-tree-"))
    const external = path.join(await mkdtemp(path.join(os.tmpdir(), "ev-external-")), "secret.txt")

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "snapshot@example.com"])
    await git(root, ["config", "user.name", "Snapshot"])
    await writeFile(path.join(root, "tracked.txt"), "base\n")
    await git(root, ["add", "tracked.txt"])
    await git(root, ["commit", "-m", "base"])
    await writeFile(path.join(root, "tracked.txt"), "changed\n")
    await writeFile(external, "must-not-be-read\n")
    await symlink(external, path.join(root, "external-link"))
    const snapshot = await new LocalGitSource().collect(root, { kind: "working_tree" })
    const link = snapshot.files.find((file) => file.path === "external-link")

    expect(snapshot.workingTreeManifest?.headBefore).toBe(snapshot.workingTreeManifest?.headAfter)
    expect(snapshot.workingTreeManifest?.orderedPaths).toEqual(["external-link", "tracked.txt"])
    expect(
      snapshot.workingTreeManifest?.files.find((file) => file.path === "external-link")
        ?.symlinkDisposition
    ).toBe("link_target_recorded_not_followed")
    expect(Buffer.from(link?.bytesBase64url ?? "", "base64url").toString("utf8")).toBe(external)
  }, 15_000)
})
