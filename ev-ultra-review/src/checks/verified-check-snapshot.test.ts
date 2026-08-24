import { execFile } from "node:child_process"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { LocalGitSource } from "../sources/local-git.js"
import { createDisposableCheckSnapshot } from "./verified-check-snapshot.js"

const exec = promisify(execFile)

const git = async (root: string, args: string[]): Promise<string> =>
  (await exec("git", ["-C", root, ...args])).stdout.trim()

describe("disposable check snapshot", () => {
  it("checks out the verified head without using or changing the launch checkout", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-check-source-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "snapshot@example.com"])
    await git(root, ["config", "user.name", "Snapshot"])
    await writeFile(path.join(root, "value.txt"), "base\n")
    await git(root, ["add", "value.txt"])
    await git(root, ["commit", "-m", "base"])
    const base = await git(root, ["rev-parse", "HEAD"])

    await writeFile(path.join(root, "value.txt"), "head\n")
    await git(root, ["add", "value.txt"])
    await git(root, ["commit", "-m", "head"])
    const head = await git(root, ["rev-parse", "HEAD"])
    const snapshot = await new LocalGitSource().collect(root, {
      kind: "range",
      range: `${base}...${head}`
    })

    await git(root, ["checkout", base])
    const disposable = await createDisposableCheckSnapshot(snapshot)

    try {
      expect(disposable.binding.headSha).toBe(head)
      expect(disposable.binding.scopeDigest).toBe(snapshot.scopeDigest)
      expect(await readFile(path.join(disposable.binding.root, "value.txt"), "utf8")).toBe("head\n")
      expect(await readFile(path.join(root, "value.txt"), "utf8")).toBe("base\n")
    } finally {
      await disposable.dispose()
    }
  }, 15_000)

  it("rejects working-tree sources", async () => {
    const snapshot = {
      source: { kind: "working_tree" as const },
      repositoryRoot: "/tmp",
      headSha: "a".repeat(40),
      diff: "",
      changedPaths: [],
      files: [],
      scopeDigest: "b".repeat(64)
    }

    await expect(createDisposableCheckSnapshot(snapshot)).rejects.toThrow("committed review source")
  })
})
