import { execFile } from "node:child_process"
import type { Stats } from "node:fs"
import { promisify } from "node:util"
import { lstat, open, readlink, realpath } from "node:fs/promises"
import path from "node:path"
import { canonicalDigest } from "../security/canonical-digest.js"
import type { VerifiedBitbucketRepositoryIdentity } from "./repository-identity.js"

const execFileAsync = promisify(execFile)

export type LocalSource =
  | { kind: "working_tree" }
  | { kind: "range"; range: string }
  | { kind: "branch"; branch: string; target: string }

export interface SnapshotFileRecord {
  path: string
  digest: string
  mode: number
  size: number
  symlink: boolean
  bytesBase64url: string
}

export interface LocalSnapshot {
  source: LocalSource
  repositoryRoot: string
  headSha: string
  baseSha?: string
  diff: string
  changedPaths: string[]
  files: SnapshotFileRecord[]
  scopeDigest: string
  repositoryIdentity?: VerifiedBitbucketRepositoryIdentity
  workingTreeManifest?: WorkingTreeSnapshotManifest
  limitation?: string
}

interface FileIdentity {
  device: number
  inode: number
  mode: number
  size: number
  modifiedMs: number
}

export interface WorkingTreeSnapshotManifest {
  repositoryRoot: string
  gitCommonDirectory: string
  worktreeIdentity: FileIdentity
  headBefore: string
  headAfter: string
  statusBefore: string
  statusAfter: string
  indexBefore: { digest: string; identity: FileIdentity }
  indexAfter: { digest: string; identity: FileIdentity }
  orderedPaths: string[]
  files: Array<{
    path: string
    preLstat: FileIdentity
    openedFstat?: FileIdentity
    postFstat?: FileIdentity
    postLstat: FileIdentity
    byteDigest: string
    symlinkDisposition: "not_symlink" | "link_target_recorded_not_followed"
  }>
  attempt: number
  manifestDigest: string
}

const identity = (value: Stats): FileIdentity => ({
  device: value.dev,
  inode: value.ino,
  mode: value.mode,
  size: value.size,
  modifiedMs: value.mtimeMs
})

const git = async (root: string, argv: string[]): Promise<string> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "utf8",
    maxBuffer: 20_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

const gitBytes = async (root: string, argv: string[]): Promise<Buffer> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "buffer",
    maxBuffer: 20_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

const safePath = (value: string): string => {
  const normalized = value.replaceAll("\\", "/")

  if (
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === ".") ||
    normalized.startsWith(".ev-ultra-review/")
  ) {
    throw new Error(`Unsafe snapshot path: ${value}`)
  }

  return normalized
}

export class LocalGitSource {
  async collect(cwd: string, source: LocalSource): Promise<LocalSnapshot> {
    const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim()
    const repositoryRoot = await realpath(root)
    let baseSha: string | undefined
    let diff: string
    let changed: string[]

    if (source.kind === "working_tree") {
      let lastError: unknown

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          return await this.collectWorkingTree(repositoryRoot, source, attempt)
        } catch (error) {
          lastError = error

          if (!(error instanceof Error) || !error.message.includes("snapshot drift")) {
            throw error
          }
        }
      }

      throw new Error(
        `Working tree snapshot drift persisted across 3 attempts: ${lastError instanceof Error ? lastError.message : "unknown drift"}`
      )
    }

    const range = source.kind === "range" ? source.range : `${source.target}...${source.branch}`
    const parts = range.split("...")

    baseSha = (await git(root, ["rev-parse", parts[0] ?? range])).trim()
    const resolvedHead = (await git(root, ["rev-parse", parts[1] ?? range])).trim()

    diff = await git(root, ["diff", "--binary", "--no-ext-diff", `${baseSha}...${resolvedHead}`])
    changed = parseDiffPaths(diff)
    const files = await this.readCommittedFiles(repositoryRoot, resolvedHead, changed)

    return {
      source,
      repositoryRoot,
      headSha: resolvedHead,
      baseSha,
      diff,
      changedPaths: changed,
      files,
      scopeDigest: canonicalDigest.json(
        "ev.scope.v1",
        {
          repositoryRoot,
          baseSha,
          headSha: resolvedHead,
          diff,
          exclusions: [".ev-ultra-review/**"]
        },
        "ev.scope.v1"
      )
    }
  }

  private async collectWorkingTree(
    repositoryRoot: string,
    source: Extract<LocalSource, { kind: "working_tree" }>,
    attempt: number
  ): Promise<LocalSnapshot> {
    const headBefore = (await git(repositoryRoot, ["rev-parse", "HEAD"])).trim()
    const statusBefore = await git(repositoryRoot, [
      "status",
      "--porcelain=v2",
      "-z",
      "--",
      ".",
      ":(exclude).ev-ultra-review/**"
    ])
    const indexBefore = await this.indexIdentity(repositoryRoot)
    const staged = await git(repositoryRoot, ["diff", "--cached", "--binary", "--no-ext-diff"])
    const unstaged = await git(repositoryRoot, ["diff", "--binary", "--no-ext-diff"])
    const untracked = (
      await git(repositoryRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
    )
      .split("\0")
      .filter((item) => Boolean(item) && !item.startsWith(".ev-ultra-review/"))
    const diff = `${staged}${unstaged}`
    const changedPaths = [...new Set([...parseDiffPaths(diff), ...untracked])]
      .filter((item) => !item.startsWith(".ev-ultra-review/"))
      .sort()
    const captured = await this.readWorkingTreeFiles(repositoryRoot, changedPaths)
    const statusAfter = await git(repositoryRoot, [
      "status",
      "--porcelain=v2",
      "-z",
      "--",
      ".",
      ":(exclude).ev-ultra-review/**"
    ])
    const headAfter = (await git(repositoryRoot, ["rev-parse", "HEAD"])).trim()
    const indexAfter = await this.indexIdentity(repositoryRoot)

    if (
      statusBefore !== statusAfter ||
      headBefore !== headAfter ||
      indexBefore.digest !== indexAfter.digest ||
      indexBefore.identity.device !== indexAfter.identity.device ||
      indexBefore.identity.inode !== indexAfter.identity.inode ||
      indexBefore.identity.size !== indexAfter.identity.size ||
      indexBefore.identity.modifiedMs !== indexAfter.identity.modifiedMs
    ) {
      throw new Error("Working tree snapshot drift detected during acquisition")
    }

    const gitCommonPath = (await git(repositoryRoot, ["rev-parse", "--git-common-dir"])).trim()
    const gitCommonDirectory = await realpath(
      path.isAbsolute(gitCommonPath) ? gitCommonPath : path.join(repositoryRoot, gitCommonPath)
    )
    const manifestBase = {
      repositoryRoot,
      gitCommonDirectory,
      worktreeIdentity: identity(await lstat(repositoryRoot)),
      headBefore,
      headAfter,
      statusBefore,
      statusAfter,
      indexBefore,
      indexAfter,
      orderedPaths: changedPaths,
      files: captured.manifestFiles,
      attempt
    }
    const workingTreeManifest: WorkingTreeSnapshotManifest = {
      ...manifestBase,
      manifestDigest: canonicalDigest.json("ev.working-tree-manifest.v1", manifestBase)
    }
    const scopeDigest = canonicalDigest.json(
      "ev.scope.v1",
      {
        repositoryRoot,
        headSha: headAfter,
        diff,
        files: captured.files.map(({ bytesBase64url: _, ...record }) => record),
        bytes: captured.files.map((record) => record.bytesBase64url),
        workingTreeManifestDigest: workingTreeManifest.manifestDigest,
        exclusions: [".ev-ultra-review/**"]
      },
      "ev.scope.v1"
    )

    return {
      source,
      repositoryRoot,
      headSha: headAfter,
      diff,
      changedPaths,
      files: captured.files,
      scopeDigest,
      workingTreeManifest,
      limitation:
        "Working-tree collection detects ordinary concurrent edits but is not an OS-atomic hostile-process snapshot."
    }
  }

  private async indexIdentity(root: string): Promise<{ digest: string; identity: FileIdentity }> {
    const indexPathValue = (await git(root, ["rev-parse", "--git-path", "index"])).trim()
    const indexPath = path.isAbsolute(indexPathValue)
      ? indexPathValue
      : path.join(root, indexPathValue)
    const handle = await open(indexPath, "r")

    try {
      const details = await handle.stat()
      const bytes = await handle.readFile()

      return {
        digest: canonicalDigest.bytes("ev.git-index.v1", bytes),
        identity: identity(details)
      }
    } finally {
      await handle.close()
    }
  }

  private async readWorkingTreeFiles(
    root: string,
    paths: string[]
  ): Promise<{
    files: SnapshotFileRecord[]
    manifestFiles: WorkingTreeSnapshotManifest["files"]
  }> {
    const records: SnapshotFileRecord[] = []
    const manifestFiles: WorkingTreeSnapshotManifest["files"] = []

    for (const raw of paths) {
      const relative = safePath(raw)

      if (relative.startsWith(".ev-ultra-review/")) {
        continue
      }

      const absolute = path.join(root, relative)
      let pre

      try {
        pre = await lstat(absolute)
      } catch {
        continue
      }

      if (pre.isDirectory()) {
        continue
      }

      if (pre.isSymbolicLink()) {
        const bytes = Buffer.from(await readlink(absolute), "utf8")
        const post = await lstat(absolute)
        const digest = canonicalDigest.bytes("ev.snapshot-file.v1", bytes)

        if (
          pre.dev !== post.dev ||
          pre.ino !== post.ino ||
          pre.mtimeMs !== post.mtimeMs ||
          pre.size !== post.size
        ) {
          throw new Error(`Working tree snapshot drift detected for symlink: ${relative}`)
        }

        records.push({
          path: relative,
          digest,
          mode: pre.mode,
          size: bytes.byteLength,
          symlink: true,
          bytesBase64url: bytes.toString("base64url")
        })
        manifestFiles.push({
          path: relative,
          preLstat: identity(pre),
          postLstat: identity(post),
          byteDigest: digest,
          symlinkDisposition: "link_target_recorded_not_followed"
        })
        continue
      }

      const handle = await open(absolute, "r")

      try {
        const opened = await handle.stat()
        const bytes = await handle.readFile()
        const after = await handle.stat()
        const post = await lstat(absolute)

        if (
          opened.dev !== after.dev ||
          opened.ino !== after.ino ||
          after.size !== post.size ||
          after.mtimeMs !== post.mtimeMs
        ) {
          throw new Error(`Working tree snapshot drift detected during file read: ${relative}`)
        }

        const digest = canonicalDigest.bytes("ev.snapshot-file.v1", bytes)

        records.push({
          path: relative,
          digest,
          mode: pre.mode,
          size: bytes.byteLength,
          symlink: pre.isSymbolicLink(),
          bytesBase64url: bytes.toString("base64url")
        })
        manifestFiles.push({
          path: relative,
          preLstat: identity(pre),
          openedFstat: identity(opened),
          postFstat: identity(after),
          postLstat: identity(post),
          byteDigest: digest,
          symlinkDisposition: "not_symlink"
        })
      } finally {
        await handle.close()
      }
    }

    return {
      files: records.sort((a, b) => a.path.localeCompare(b.path, "en")),
      manifestFiles: manifestFiles.sort((a, b) => a.path.localeCompare(b.path, "en"))
    }
  }

  private async readCommittedFiles(
    root: string,
    revision: string,
    paths: string[]
  ): Promise<SnapshotFileRecord[]> {
    const records: SnapshotFileRecord[] = []

    for (const raw of paths) {
      const relative = safePath(raw)

      try {
        await git(root, ["cat-file", "-e", `${revision}:${relative}`])
      } catch {
        continue
      }

      const bytes = await gitBytes(root, ["show", `${revision}:${relative}`])
      const treeEntry = (await git(root, ["ls-tree", revision, "--", relative])).trim()

      const modeText = treeEntry.match(/^(\d+)\s/u)?.[1]

      if (!modeText) {
        continue
      }

      const mode = Number.parseInt(modeText, 8)

      records.push({
        path: relative,
        digest: canonicalDigest.bytes("ev.snapshot-file.v1", bytes),
        mode,
        size: bytes.byteLength,
        symlink: modeText === "120000",
        bytesBase64url: bytes.toString("base64url")
      })
    }

    return records.sort((a, b) => a.path.localeCompare(b.path, "en"))
  }
}

export const parseDiffPaths = (diff: string): string[] =>
  [
    ...new Set(
      [...diff.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)]
        .map((match) => match[2] ?? "")
        .filter((item) => !item.replaceAll("\\", "/").startsWith(".ev-ultra-review/"))
        .map(safePath)
    )
  ]
    .filter(Boolean)
    .filter((item) => !item.startsWith(".ev-ultra-review/"))
    .sort()
