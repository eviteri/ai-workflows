import { execFile } from "node:child_process"
import path from "node:path"
import { promisify } from "node:util"
import { canonicalDigest } from "../security/canonical-digest.js"
import type { LocalSnapshot, SnapshotFileRecord } from "../sources/local-git.js"

const exec = promisify(execFile)

export interface ContextSelectionManifest {
  scopeDigest: string
  consideredCandidateIds: string[]
  orderedInputArtifactIds: string[]
  included: Array<{ path: string; reason: string; priorityTier: number; byteLength: number }>
  omitted: Array<{ path: string; reason: string }>
  truncationBlocks: Array<{ requirementId: string; reason: string }>
  maxFiles: number
  maxBytes: number
  selectedBytes: number
  manifestDigest: string
}

export interface SelectedContext {
  files: SnapshotFileRecord[]
  manifest: ContextSelectionManifest
}

interface Candidate {
  path: string
  reason: string
  priorityTier: number
  mandatory: boolean
}

const git = async (root: string, args: string[], encoding: "utf8" | "buffer") => {
  const result = await exec("git", ["-C", root, ...args], {
    encoding,
    maxBuffer: 30_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

const safeRepositoryPath = (value: string): string => {
  const normalized = value.replaceAll("\\", "/")

  if (
    !normalized ||
    path.posix.isAbsolute(normalized) ||
    normalized.startsWith(".ev-ultra-review/") ||
    normalized.split("/").some((part) => part === "." || part === "..")
  ) {
    throw new Error(`Unsafe context path: ${value}`)
  }

  return normalized
}

const changedStem = (value: string): string =>
  path.posix
    .basename(value)
    .replace(/\.(test|spec)?\.[^.]+$/u, "")
    .replace(/\.[^.]+$/u, "")

const relativeImports = (file: SnapshotFileRecord): string[] => {
  if (!/\.(?:[cm]?[jt]sx?|py|go|java|kt|swift)$/u.test(file.path)) {
    return []
  }

  const text = Buffer.from(file.bytesBase64url, "base64url").toString("utf8")
  const values = [
    ...text.matchAll(/(?:from\s+|import\s*\(|require\s*\()\s*["'](\.{1,2}\/[^"']+)["']/gu)
  ].map((match) => match[1] ?? "")

  return values
    .filter(Boolean)
    .map((value) => path.posix.normalize(path.posix.join(path.posix.dirname(file.path), value)))
}

const importMatches = (candidate: string, imports: string[]): boolean =>
  imports.some(
    (value) =>
      candidate === value ||
      candidate.replace(/\.[^.]+$/u, "") === value ||
      candidate.replace(/\/index\.[^.]+$/u, "") === value
  )

const candidatePlan = (snapshot: LocalSnapshot, trackedPaths: string[]): Candidate[] => {
  const changed = new Set(snapshot.changedPaths)
  const imports = snapshot.files.flatMap(relativeImports)
  const stems = new Set(snapshot.changedPaths.map(changedStem).filter(Boolean))

  return trackedPaths
    .map((candidate): Candidate | undefined => {
      if (changed.has(candidate)) {
        return { path: candidate, reason: "changed_file", priorityTier: 1, mandatory: true }
      }

      if (importMatches(candidate, imports)) {
        return {
          path: candidate,
          reason: "direct_relative_import",
          priorityTier: 2,
          mandatory: false
        }
      }

      if (
        /(^|\/)(AGENTS\.md|README(?:\.[^/]*)?|CONTRIBUTING(?:\.[^/]*)?|package\.json|pom\.xml|go\.mod|pyproject\.toml)$/iu.test(
          candidate
        )
      ) {
        return {
          path: candidate,
          reason: "repository_instruction_or_manifest",
          priorityTier: 3,
          mandatory: false
        }
      }

      if (
        /(?:^|\/)(?:test|tests|spec|specs)(?:\/|$)|\.(?:test|spec)\.[^.]+$/u.test(candidate) &&
        [...stems].some((stem) => changedStem(candidate).includes(stem))
      ) {
        return { path: candidate, reason: "related_test", priorityTier: 4, mandatory: false }
      }

      return undefined
    })
    .filter((candidate): candidate is Candidate => Boolean(candidate))
    .sort(
      (left, right) =>
        left.priorityTier - right.priorityTier ||
        Buffer.from(left.path).compare(Buffer.from(right.path))
    )
}

const committedFile = async (
  root: string,
  revision: string,
  candidate: Candidate
): Promise<SnapshotFileRecord> => {
  const bytes = (await git(root, ["show", `${revision}:${candidate.path}`], "buffer")) as Buffer
  const treeEntry = String(
    await git(root, ["ls-tree", revision, "--", candidate.path], "utf8")
  ).trim()
  const modeText = treeEntry.match(/^(\d+)\s/u)?.[1]

  if (!modeText) {
    throw new Error(`Context path is missing from committed tree: ${candidate.path}`)
  }

  return {
    path: candidate.path,
    digest: canonicalDigest.bytes("ev.snapshot-file.v1", bytes),
    mode: Number.parseInt(modeText, 8),
    size: bytes.byteLength,
    symlink: modeText === "120000",
    bytesBase64url: bytes.toString("base64url")
  }
}

export const selectContext = async (
  snapshot: LocalSnapshot,
  budget: { maxFiles: number; maxBytes: number }
): Promise<SelectedContext> => {
  const trackedPaths =
    snapshot.source.kind === "working_tree"
      ? snapshot.files.map((file) => file.path)
      : String(
          await git(
            snapshot.repositoryRoot,
            ["ls-tree", "-r", "--name-only", "-z", snapshot.headSha],
            "utf8"
          )
        )
          .split("\0")
          .filter(Boolean)
          .map(safeRepositoryPath)
  const candidates = candidatePlan(snapshot, trackedPaths)
  const selected: Array<{ candidate: Candidate; file: SnapshotFileRecord }> = []
  const omitted: ContextSelectionManifest["omitted"] = []
  const truncationBlocks: ContextSelectionManifest["truncationBlocks"] = []
  let selectedBytes = 0

  for (const candidate of candidates) {
    const existing = snapshot.files.find((file) => file.path === candidate.path)
    const file =
      existing ?? (await committedFile(snapshot.repositoryRoot, snapshot.headSha, candidate))
    const exceeds =
      selected.length >= budget.maxFiles || selectedBytes + file.size > budget.maxBytes

    if (exceeds) {
      if (candidate.mandatory) {
        truncationBlocks.push({
          requirementId: `changed-file:${candidate.path}`,
          reason: "Mandatory changed content exceeds the configured context budget."
        })
      } else {
        omitted.push({ path: candidate.path, reason: "context_budget_exhausted" })
      }

      continue
    }

    selected.push({ candidate, file })
    selectedBytes += file.size
  }

  if (truncationBlocks.length) {
    throw new Error(
      `Mandatory context exceeds budget: ${truncationBlocks.map((item) => item.requirementId).join(", ")}`
    )
  }

  const base = {
    scopeDigest: snapshot.scopeDigest,
    consideredCandidateIds: candidates.map((candidate) =>
      canonicalDigest.json("ev.context-candidate.v1", candidate)
    ),
    orderedInputArtifactIds: selected.map(({ file }) => file.digest),
    included: selected.map(({ candidate, file }) => ({
      path: file.path,
      reason: candidate.reason,
      priorityTier: candidate.priorityTier,
      byteLength: file.size
    })),
    omitted,
    truncationBlocks,
    maxFiles: budget.maxFiles,
    maxBytes: budget.maxBytes,
    selectedBytes
  }

  return {
    files: selected.map(({ file }) => file),
    manifest: {
      ...base,
      manifestDigest: canonicalDigest.json("ev.context-selection-manifest.v1", base)
    }
  }
}
