import { mkdtemp, realpath } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  CommandRunner,
  commandPolicyDigest,
  commandRequestDigest,
  executableDigest,
  type CommandPolicy,
  type CommandRequest,
  type QualifiedSandboxExecutor
} from "./command-runner.js"

const request = (cwd: string, digest: string, policy?: CommandPolicy): CommandRequest => {
  const base = {
    id: "c",
    executable: "/bin/echo",
    executableDigest: digest,
    argv: ["hello"] as [string, ...string[]],
    shell: false as const,
    cwd,
    environment: {},
    readRoots: [],
    writeRoots: [],
    networkOrigins: [],
    definitionSource: "protected_base" as const,
    snapshotHeadSha: "a".repeat(40),
    snapshotScopeDigest: "b".repeat(64),
    policyDigest: policy ? commandPolicyDigest(policy) : "untrusted"
  }

  return { ...base, requestDigest: commandRequestDigest(base) }
}

describe("CommandRunner", () => {
  it("fails closed without qualified isolation", async () => {
    const result = await new CommandRunner().run(
      {
        id: "c",
        executable: "/bin/echo",
        executableDigest: "bad",
        argv: ["hello"],
        shell: false,
        cwd: "/tmp",
        environment: {},
        readRoots: [],
        writeRoots: [],
        networkOrigins: [],
        definitionSource: "pr_head_proposal",
        snapshotHeadSha: "a".repeat(40),
        snapshotScopeDigest: "b".repeat(64),
        policyDigest: "p",
        requestDigest: "r"
      },
      {
        allowedExecutables: {},
        allowedArgv: {},
        allowedEnvironmentKeys: [],
        allowedReadRoots: [],
        allowedWriteRoots: [],
        allowedNetworkOrigins: [],
        timeoutMs: 10,
        maxOutputBytes: 100,
        qualifiedSandbox: false
      }
    )

    expect(result.status).toBe("blocked")
  })

  it("runs only inside the exact snapshot bound by trusted policy", async () => {
    const repositoryRoot = await mkdtemp(path.join(os.tmpdir(), "ev-check-repository-"))
    const snapshotRoot = await mkdtemp(path.join(os.tmpdir(), "ev-check-snapshot-"))
    const digest = await executableDigest("/bin/echo")
    const sandbox: QualifiedSandboxExecutor = {
      qualificationArtifactId: "qualified-sandbox",
      execute: async (received) => ({
        status: "passed",
        exitCode: 0,
        output: received.cwd,
        reason: "executed"
      })
    }
    const policy: CommandPolicy = {
      allowedExecutables: { ["/bin/echo"]: [digest] },
      allowedArgv: { ["/bin/echo"]: [["hello"]] },
      allowedEnvironmentKeys: [],
      allowedReadRoots: [],
      allowedWriteRoots: [],
      allowedNetworkOrigins: [],
      timeoutMs: 10,
      maxOutputBytes: 100,
      qualifiedSandbox: true,
      verifiedSnapshot: {
        root: snapshotRoot,
        repositoryRoot,
        headSha: "a".repeat(40),
        scopeDigest: "b".repeat(64),
        isolation: "disposable_worktree"
      }
    }
    const result = await new CommandRunner(sandbox).run(
      request(snapshotRoot, digest, policy),
      policy
    )

    expect(result).toMatchObject({ status: "passed", output: await realpath(snapshotRoot) })
  })

  it("rejects the launch directory and mismatched snapshot bindings", async () => {
    const repositoryRoot = await mkdtemp(path.join(os.tmpdir(), "ev-check-repository-"))
    const snapshotRoot = await mkdtemp(path.join(os.tmpdir(), "ev-check-snapshot-"))
    const digest = await executableDigest("/bin/echo")
    const sandbox: QualifiedSandboxExecutor = {
      qualificationArtifactId: "qualified-sandbox",
      execute: async () => ({ status: "passed", output: "", reason: "executed" })
    }
    const policy: CommandPolicy = {
      allowedExecutables: { ["/bin/echo"]: [digest] },
      allowedArgv: { ["/bin/echo"]: [["hello"]] },
      allowedEnvironmentKeys: [],
      allowedReadRoots: [],
      allowedWriteRoots: [],
      allowedNetworkOrigins: [],
      timeoutMs: 10,
      maxOutputBytes: 100,
      qualifiedSandbox: true,
      verifiedSnapshot: {
        root: snapshotRoot,
        repositoryRoot,
        headSha: "a".repeat(40),
        scopeDigest: "b".repeat(64),
        isolation: "disposable_worktree"
      }
    }

    const launchDirectoryResult = await new CommandRunner(sandbox).run(
      request(repositoryRoot, digest, policy),
      policy
    )
    const mismatchedHeadResult = await new CommandRunner(sandbox).run(
      { ...request(snapshotRoot, digest, policy), snapshotHeadSha: "c".repeat(40) },
      policy
    )

    expect(launchDirectoryResult.status).toBe("blocked")
    expect(launchDirectoryResult.reason).toContain("not bound")
    expect(mismatchedHeadResult.status).toBe("blocked")
    expect(mismatchedHeadResult.reason).toContain("not bound")
  })

  it("rejects argv that was not approved exactly", async () => {
    const repositoryRoot = await mkdtemp(path.join(os.tmpdir(), "ev-check-repository-"))
    const snapshotRoot = await mkdtemp(path.join(os.tmpdir(), "ev-check-snapshot-"))
    const digest = await executableDigest("/bin/echo")
    const sandbox: QualifiedSandboxExecutor = {
      qualificationArtifactId: "qualified-sandbox",
      execute: async () => ({ status: "passed", output: "", reason: "executed" })
    }
    const policy: CommandPolicy = {
      allowedExecutables: { ["/bin/echo"]: [digest] },
      allowedArgv: { ["/bin/echo"]: [["hello"]] },
      allowedEnvironmentKeys: [],
      allowedReadRoots: [],
      allowedWriteRoots: [],
      allowedNetworkOrigins: [],
      timeoutMs: 10,
      maxOutputBytes: 100,
      qualifiedSandbox: true,
      verifiedSnapshot: {
        root: snapshotRoot,
        repositoryRoot,
        headSha: "a".repeat(40),
        scopeDigest: "b".repeat(64),
        isolation: "disposable_worktree"
      }
    }
    const allowedRequest = request(snapshotRoot, digest, policy)
    const { requestDigest: _requestDigest, ...unexpectedBase } = {
      ...allowedRequest,
      argv: ["unexpected"] as [string, ...string[]]
    }
    const result = await new CommandRunner(sandbox).run(
      { ...unexpectedBase, requestDigest: commandRequestDigest(unexpectedBase) },
      policy
    )

    expect(result.status).toBe("blocked")
    expect(result.reason).toContain("argv")
  })

  it("fails closed when snapshot paths cannot be canonicalized", async () => {
    const digest = await executableDigest("/bin/echo")
    const sandbox: QualifiedSandboxExecutor = {
      qualificationArtifactId: "qualified-sandbox",
      execute: async () => ({ status: "passed", output: "", reason: "executed" })
    }
    const result = await new CommandRunner(sandbox).run(request("/missing/ev-snapshot", digest), {
      allowedExecutables: { ["/bin/echo"]: [digest] },
      allowedArgv: { ["/bin/echo"]: [["hello"]] },
      allowedEnvironmentKeys: [],
      allowedReadRoots: [],
      allowedWriteRoots: [],
      allowedNetworkOrigins: [],
      timeoutMs: 10,
      maxOutputBytes: 100,
      qualifiedSandbox: true,
      verifiedSnapshot: {
        root: "/missing/ev-snapshot",
        repositoryRoot: "/missing/ev-repository",
        headSha: "a".repeat(40),
        scopeDigest: "b".repeat(64),
        isolation: "disposable_worktree"
      }
    })

    expect(result.status).toBe("blocked")
    expect(result.reason).toContain("canonicalized")
  })
})
