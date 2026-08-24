import { execFile } from "node:child_process"
import { mkdtemp, mkdir, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { LocalGitSource } from "../sources/local-git.js"
import { selectContext } from "./context-selector.js"

const exec = promisify(execFile)

const git = async (root: string, args: string[]): Promise<string> =>
  (await exec("git", ["-C", root, ...args])).stdout.trim()

describe("selectContext", () => {
  it("loads deterministic committed imports, instructions, and related tests", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-context-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "context@example.com"])
    await git(root, ["config", "user.name", "Context"])
    await mkdir(path.join(root, "src"))
    await mkdir(path.join(root, "tests"))
    await writeFile(path.join(root, "src", "service.ts"), 'import { value } from "./util"\n')
    await writeFile(path.join(root, "src", "util.ts"), "export const value = 1\n")
    await writeFile(path.join(root, "tests", "service.test.ts"), "// related test\n")
    await writeFile(path.join(root, "README.md"), "# Instructions\n")
    await writeFile(path.join(root, "unrelated.txt"), "unrelated\n")
    await git(root, ["add", "."])
    await git(root, ["commit", "-m", "base"])
    const base = await git(root, ["rev-parse", "HEAD"])

    await writeFile(
      path.join(root, "src", "service.ts"),
      'import { value } from "./util"\nexport const result = value + 1\n'
    )
    await git(root, ["add", "src/service.ts"])
    await git(root, ["commit", "-m", "change"])
    const head = await git(root, ["rev-parse", "HEAD"])
    const snapshot = await new LocalGitSource().collect(root, {
      kind: "range",
      range: `${base}...${head}`
    })
    const context = await selectContext(snapshot, { maxFiles: 10, maxBytes: 100_000 })

    expect(context.files.map((file) => file.path)).toEqual([
      "src/service.ts",
      "src/util.ts",
      "README.md",
      "tests/service.test.ts"
    ])
    expect(context.manifest.omitted).toEqual([])
    expect(context.manifest.manifestDigest).toHaveLength(64)
  }, 15_000)

  it("fails closed when mandatory changed bytes exceed the context budget", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-context-budget-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "context@example.com"])
    await git(root, ["config", "user.name", "Context"])
    await writeFile(path.join(root, "large.txt"), "base\n")
    await git(root, ["add", "large.txt"])
    await git(root, ["commit", "-m", "base"])
    const base = await git(root, ["rev-parse", "HEAD"])

    await writeFile(path.join(root, "large.txt"), "x".repeat(2_000))
    await git(root, ["add", "large.txt"])
    await git(root, ["commit", "-m", "large"])
    const head = await git(root, ["rev-parse", "HEAD"])
    const snapshot = await new LocalGitSource().collect(root, {
      kind: "range",
      range: `${base}...${head}`
    })

    await expect(selectContext(snapshot, { maxFiles: 10, maxBytes: 1_000 })).rejects.toThrow(
      "Mandatory context exceeds budget"
    )
  }, 15_000)
})
