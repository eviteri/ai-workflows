import { execFile } from "node:child_process"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { LocalSnapshot } from "../sources/local-git.js"
import type { VerifiedCheckSnapshot } from "./command-runner.js"

const execFileAsync = promisify(execFile)

export interface DisposableCheckSnapshot {
  binding: VerifiedCheckSnapshot
  dispose: () => Promise<void>
}

const git = async (root: string, argv: string[]): Promise<string> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "utf8",
    maxBuffer: 1_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

export const createDisposableCheckSnapshot = async (
  snapshot: LocalSnapshot,
  temporaryRoot = os.tmpdir()
): Promise<DisposableCheckSnapshot> => {
  if (snapshot.source.kind === "working_tree") {
    throw new Error("Disposable Git check snapshots require a committed review source")
  }

  const repositoryRoot = await realpath(snapshot.repositoryRoot)
  const container = await mkdtemp(path.join(temporaryRoot, "ev-check-snapshot-"))
  const worktree = path.join(container, "worktree")
  let added = false

  try {
    await git(repositoryRoot, ["cat-file", "-e", `${snapshot.headSha}^{commit}`])
    await git(repositoryRoot, ["worktree", "add", "--detach", worktree, snapshot.headSha])
    added = true
    const root = await realpath(worktree)
    const checkedOutHead = (await git(root, ["rev-parse", "HEAD"])).trim()

    if (checkedOutHead !== snapshot.headSha) {
      throw new Error("Disposable check worktree does not match the verified review head")
    }

    return {
      binding: {
        root,
        repositoryRoot,
        headSha: snapshot.headSha,
        scopeDigest: snapshot.scopeDigest,
        isolation: "disposable_worktree"
      },
      dispose: async () => {
        await git(repositoryRoot, ["worktree", "remove", "--force", root])
        await rm(container, { recursive: true, force: true })
      }
    }
  } catch (error) {
    if (added) {
      await git(repositoryRoot, ["worktree", "remove", "--force", worktree]).catch(() => undefined)
    }

    await rm(container, { recursive: true, force: true })
    throw error
  }
}
