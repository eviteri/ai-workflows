import { execFile } from "node:child_process"
import { mkdtemp, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { LocalGitSource, type LocalSnapshot } from "../sources/local-git.js"
import type { CheckPlan } from "./check-planner.js"
import { runPlannedChecks } from "./check-orchestrator.js"
import { CommandRunner, executableDigest, type QualifiedSandboxExecutor } from "./command-runner.js"

const exec = promisify(execFile)

const git = async (root: string, args: string[]): Promise<string> =>
  (await exec("git", ["-C", root, ...args])).stdout.trim()

const plan: CheckPlan = {
  selected: [
    {
      id: "check",
      purpose: "targeted_test",
      executableName: "npm",
      argv: ["npm", "run", "test"],
      definitionSource: "pr_head_proposal",
      reason: "test"
    }
  ],
  omitted: [],
  planDigest: "a".repeat(64)
}

const snapshot: LocalSnapshot = {
  source: { kind: "range", range: "base...head" },
  repositoryRoot: "/tmp",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  diff: "",
  changedPaths: [],
  files: [],
  scopeDigest: "c".repeat(64)
}

describe("runPlannedChecks", () => {
  it("records selected checks as blocked when no qualified runtime exists", async () => {
    const results = await runPlannedChecks(snapshot, plan)

    expect(results).toHaveLength(1)
    expect(results[0]?.status).toBe("blocked")
    expect(results[0]?.reason).toContain("qualified")
  })

  it("executes an exactly allowlisted argv in a disposable verified snapshot", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-check-orchestration-"))

    await exec("git", ["init", root])
    await git(root, ["config", "user.email", "checks@example.com"])
    await git(root, ["config", "user.name", "Checks"])
    await writeFile(path.join(root, "value.txt"), "base\n")
    await git(root, ["add", "value.txt"])
    await git(root, ["commit", "-m", "base"])
    const base = await git(root, ["rev-parse", "HEAD"])

    await writeFile(path.join(root, "value.txt"), "head\n")
    await git(root, ["add", "value.txt"])
    await git(root, ["commit", "-m", "head"])
    const head = await git(root, ["rev-parse", "HEAD"])
    const committed = await new LocalGitSource().collect(root, {
      kind: "range",
      range: `${base}...${head}`
    })
    const digest = await executableDigest("/bin/echo")
    const sandbox: QualifiedSandboxExecutor = {
      qualificationArtifactId: "qualified-test-sandbox",
      execute: async (request) => ({
        status: "passed",
        exitCode: 0,
        output: request.cwd,
        reason: "exact argv executed"
      })
    }
    const exactPlan: CheckPlan = {
      selected: [
        {
          id: "echo-check",
          purpose: "targeted_test",
          executableName: "echo",
          argv: ["echo", "hello"],
          definitionSource: "pr_head_proposal",
          reason: "integration fixture"
        }
      ],
      omitted: [],
      planDigest: "d".repeat(64)
    }
    const results = await runPlannedChecks(committed, exactPlan, {
      runner: new CommandRunner(sandbox),
      policy: {
        allowedExecutables: { ["/bin/echo"]: [digest] },
        allowedArgv: { ["/bin/echo"]: [["hello"]] },
        allowedEnvironmentKeys: [],
        allowedReadRoots: [],
        allowedWriteRoots: [],
        allowedNetworkOrigins: [],
        timeoutMs: 10,
        maxOutputBytes: 100,
        qualifiedSandbox: true
      }
    })

    expect(results).toEqual([
      {
        id: "echo-check",
        status: "passed",
        command: '"echo" "hello"',
        reason: "exact argv executed",
        exitCode: 0
      }
    ])
  }, 15_000)
})
