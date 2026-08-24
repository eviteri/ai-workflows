import { createHash } from "node:crypto"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { canonicalDigest } from "../security/canonical-digest.js"

export interface CommandRequest {
  id: string
  executable: string
  executableDigest: string
  argv: [string, ...string[]]
  shell: false
  cwd: string
  environment: Record<string, string>
  readRoots: string[]
  writeRoots: string[]
  networkOrigins: string[]
  definitionSource: "cli" | "protected_base" | "pr_head_proposal"
  snapshotHeadSha: string
  snapshotScopeDigest: string
  policyDigest: string
  requestDigest: string
}

export interface VerifiedCheckSnapshot {
  root: string
  repositoryRoot: string
  headSha: string
  scopeDigest: string
  isolation: "disposable_worktree" | "qualified_immutable_snapshot"
}

export interface CommandPolicy {
  allowedExecutables: Record<string, string[]>
  allowedArgv: Record<string, string[][]>
  allowedEnvironmentKeys: string[]
  allowedReadRoots: string[]
  allowedWriteRoots: string[]
  allowedNetworkOrigins: string[]
  timeoutMs: number
  maxOutputBytes: number
  qualifiedSandbox: boolean
  verifiedSnapshot?: VerifiedCheckSnapshot
}

export interface CheckResult {
  status: "passed" | "failed" | "blocked"
  exitCode?: number
  output: string
  reason: string
}

export interface QualifiedSandboxExecutor {
  readonly qualificationArtifactId: string
  execute(request: CommandRequest, policy: CommandPolicy): Promise<CheckResult>
}

export const commandPolicyDigest = (
  policy: Omit<CommandPolicy, "verifiedSnapshot"> | CommandPolicy
): string => {
  const { verifiedSnapshot: _verifiedSnapshot, ...trustedPolicy } = policy as CommandPolicy

  return canonicalDigest.json("ev.command-policy.v1", trustedPolicy)
}

export const commandRequestDigest = (request: Omit<CommandRequest, "requestDigest">): string =>
  canonicalDigest.json("ev.command-request.v1", request)

export const executableDigest = async (executable: string): Promise<string> => {
  const bytes = await import("node:fs/promises").then(({ readFile }) => readFile(executable))

  return createHash("sha256").update(bytes).digest("hex")
}

export class CommandRunner {
  constructor(private readonly sandbox?: QualifiedSandboxExecutor) {}

  async run(request: CommandRequest, policy: CommandPolicy): Promise<CheckResult> {
    if (!policy.qualifiedSandbox || !this.sandbox?.qualificationArtifactId) {
      return {
        status: "blocked",
        output: "",
        reason: "No qualified OS/process sandbox is configured."
      }
    }

    if (!policy.verifiedSnapshot) {
      return {
        status: "blocked",
        output: "",
        reason: "No verified snapshot is bound to the command policy."
      }
    }

    let snapshotRoot: string
    let requestRoot: string
    let repositoryRoot: string

    try {
      snapshotRoot = await realpath(policy.verifiedSnapshot.root)
      requestRoot = await realpath(request.cwd)
      repositoryRoot = await realpath(policy.verifiedSnapshot.repositoryRoot)
    } catch {
      return {
        status: "blocked",
        output: "",
        reason: "Verified snapshot paths could not be canonicalized."
      }
    }

    if (
      requestRoot !== snapshotRoot ||
      request.snapshotHeadSha !== policy.verifiedSnapshot.headSha ||
      request.snapshotScopeDigest !== policy.verifiedSnapshot.scopeDigest
    ) {
      return {
        status: "blocked",
        output: "",
        reason: "Command is not bound to the verified review snapshot."
      }
    }

    if (request.policyDigest !== commandPolicyDigest(policy)) {
      return { status: "blocked", output: "", reason: "Command policy digest mismatch." }
    }

    const { requestDigest: _requestDigest, ...requestWithoutDigest } = request

    if (request.requestDigest !== commandRequestDigest(requestWithoutDigest)) {
      return { status: "blocked", output: "", reason: "Command request digest mismatch." }
    }

    if (snapshotRoot === repositoryRoot) {
      return {
        status: "blocked",
        output: "",
        reason: "Check snapshot must not be the source repository working directory."
      }
    }

    if (request.shell !== false || request.argv.some((arg) => /[\n\r\0]/.test(arg))) {
      return { status: "blocked", output: "", reason: "Unsafe argv request." }
    }

    let executable: string
    let digest: string

    try {
      executable = await realpath(request.executable)
      digest = await executableDigest(executable)
    } catch {
      return { status: "blocked", output: "", reason: "Executable could not be verified." }
    }

    if (
      digest !== request.executableDigest ||
      !policy.allowedExecutables[executable]?.includes(digest)
    ) {
      return { status: "blocked", output: "", reason: "Executable is not allowlisted by digest." }
    }

    if (
      !policy.allowedArgv[executable]?.some(
        (allowed) => JSON.stringify(allowed) === JSON.stringify(request.argv)
      )
    ) {
      return { status: "blocked", output: "", reason: "Canonical argv is not explicitly allowed." }
    }

    if (
      Object.keys(request.environment).some((key) => !policy.allowedEnvironmentKeys.includes(key))
    ) {
      return {
        status: "blocked",
        output: "",
        reason: "Environment contains a non-allowlisted key."
      }
    }

    if (request.networkOrigins.some((origin) => !policy.allowedNetworkOrigins.includes(origin))) {
      return { status: "blocked", output: "", reason: "Network origin is not allowlisted." }
    }

    const contains = (root: string, candidate: string): boolean => {
      const relative = path.relative(root, candidate)

      return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))
    }

    try {
      const allowedReadRoots = await Promise.all(
        [snapshotRoot, ...policy.allowedReadRoots].map((root) => realpath(root))
      )
      const allowedWriteRoots = await Promise.all(
        [snapshotRoot, ...policy.allowedWriteRoots].map((root) => realpath(root))
      )
      const requestedReadRoots = await Promise.all(request.readRoots.map((root) => realpath(root)))
      const requestedWriteRoots = await Promise.all(
        request.writeRoots.map((root) => realpath(root))
      )

      if (
        requestedReadRoots.some(
          (requested) => !allowedReadRoots.some((allowed) => contains(allowed, requested))
        ) ||
        requestedWriteRoots.some(
          (requested) => !allowedWriteRoots.some((allowed) => contains(allowed, requested))
        )
      ) {
        return { status: "blocked", output: "", reason: "Filesystem root is not allowlisted." }
      }
    } catch {
      return { status: "blocked", output: "", reason: "Filesystem roots could not be verified." }
    }

    return this.sandbox.execute({ ...request, cwd: snapshotRoot, executable }, policy)
  }
}
