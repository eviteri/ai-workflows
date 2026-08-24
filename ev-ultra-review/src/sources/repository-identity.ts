import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export interface BitbucketRepositoryCoordinates {
  workspace: string
  repository: string
}

export interface VerifiedBitbucketRepositoryIdentity extends BitbucketRepositoryCoordinates {
  provider: "bitbucket"
  canonicalIdentity: string
  repositoryRoot: string
  remoteNames: string[]
}

const normalizeIdentityPart = (value: string, label: string): string => {
  let decoded: string

  try {
    decoded = decodeURIComponent(value)
  } catch {
    throw new Error(`Bitbucket remote contains an invalid encoded ${label}`)
  }

  const normalized = decoded.normalize("NFC").trim().toLowerCase()

  if (!normalized || normalized.includes("/") || /\s/u.test(normalized)) {
    throw new Error(`Bitbucket remote contains an invalid ${label}`)
  }

  return normalized
}

const identityFromPath = (remotePath: string): BitbucketRepositoryCoordinates => {
  const segments = remotePath.replace(/^\/+|\/+$/gu, "").split("/")

  if (segments.length !== 2 || !segments[0] || !segments[1]) {
    throw new Error("Bitbucket remote must identify exactly one workspace and repository")
  }

  const repository = segments[1].replace(/\.git$/iu, "")

  return {
    workspace: normalizeIdentityPart(segments[0], "workspace"),
    repository: normalizeIdentityPart(repository, "repository")
  }
}

export const parseBitbucketRemoteUrl = (
  value: string
): BitbucketRepositoryCoordinates | undefined => {
  const trimmed = value.trim()
  const scpStyle = trimmed.match(/^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/u)

  if (scpStyle?.[1]?.toLowerCase() === "bitbucket.org" && scpStyle[2]) {
    return identityFromPath(scpStyle[2])
  }

  let url: URL

  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }

  if (url.hostname.toLowerCase() !== "bitbucket.org") {
    return undefined
  }

  if (!["https:", "ssh:", "git:"].includes(url.protocol) || url.search || url.hash) {
    throw new Error("Bitbucket remote URL uses an unsupported form")
  }

  return identityFromPath(url.pathname)
}

const git = async (root: string, argv: string[]): Promise<string> => {
  const result = await execFileAsync("git", ["-C", root, ...argv], {
    encoding: "utf8",
    maxBuffer: 1_000_000,
    env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0" }
  })

  return result.stdout
}

export const verifyBitbucketRepositoryIdentity = async (
  cwd: string,
  expected: BitbucketRepositoryCoordinates
): Promise<VerifiedBitbucketRepositoryIdentity> => {
  const root = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim()
  const repositoryRoot = await realpath(root)
  const remoteNames = (await git(repositoryRoot, ["remote"]))
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right, "en"))
  const observed = new Map<string, Set<string>>()

  for (const remoteName of remoteNames) {
    const urls = (await git(repositoryRoot, ["remote", "get-url", "--all", remoteName]))
      .split("\n")
      .map((url) => url.trim())
      .filter(Boolean)

    for (const url of urls) {
      const identity = parseBitbucketRemoteUrl(url)

      if (!identity) {
        continue
      }

      const canonical = `${identity.workspace}/${identity.repository}`
      const names = observed.get(canonical) ?? new Set<string>()

      names.add(remoteName)
      observed.set(canonical, names)
    }
  }

  if (observed.size === 0) {
    throw new Error("Local repository has no recognizable Bitbucket remote identity")
  }

  if (observed.size !== 1) {
    throw new Error(
      `Local repository has ambiguous Bitbucket remote identities: ${[...observed.keys()].sort().join(", ")}`
    )
  }

  const entry = [...observed.entries()][0]

  if (!entry) {
    throw new Error("Local repository identity could not be determined")
  }

  const [canonicalIdentity, matchingRemoteNames] = entry
  const expectedIdentity = `${expected.workspace.normalize("NFC").toLowerCase()}/${expected.repository.normalize("NFC").toLowerCase()}`

  if (canonicalIdentity !== expectedIdentity) {
    throw new Error(
      `Local repository identity ${canonicalIdentity} does not match Bitbucket PR destination ${expectedIdentity}`
    )
  }

  return {
    provider: "bitbucket",
    workspace: expected.workspace.normalize("NFC").toLowerCase(),
    repository: expected.repository.normalize("NFC").toLowerCase(),
    canonicalIdentity,
    repositoryRoot,
    remoteNames: [...matchingRemoteNames].sort((left, right) => left.localeCompare(right, "en"))
  }
}
