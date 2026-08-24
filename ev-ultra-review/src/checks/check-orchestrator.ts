import path from "node:path"
import type { LocalSnapshot } from "../sources/local-git.js"
import {
  commandPolicyDigest,
  commandRequestDigest,
  type CommandPolicy,
  type CommandRunner
} from "./command-runner.js"
import type { CheckPlan } from "./check-planner.js"
import { createDisposableCheckSnapshot } from "./verified-check-snapshot.js"

export interface ReviewCheckResult {
  id: string
  status: "passed" | "failed" | "blocked"
  command: string
  reason: string
  exitCode?: number
}

export interface ReviewCheckRuntime {
  runner: CommandRunner
  policy: Omit<CommandPolicy, "verifiedSnapshot">
}

const displayCommand = (argv: string[]): string =>
  argv.map((item) => JSON.stringify(item)).join(" ")

export const runPlannedChecks = async (
  snapshot: LocalSnapshot,
  plan: CheckPlan,
  runtime?: ReviewCheckRuntime
): Promise<ReviewCheckResult[]> => {
  if (!plan.selected.length) {
    return []
  }

  if (!runtime) {
    return plan.selected.map((check) => ({
      id: check.id,
      status: "blocked",
      command: displayCommand(check.argv),
      reason: "No qualified check runtime and trusted executable policy are configured."
    }))
  }

  if (snapshot.source.kind === "working_tree") {
    return plan.selected.map((check) => ({
      id: check.id,
      status: "blocked",
      command: displayCommand(check.argv),
      reason: "Working-tree checks require a separately qualified immutable snapshot provider."
    }))
  }

  const disposable = await createDisposableCheckSnapshot(snapshot)

  try {
    const results: ReviewCheckResult[] = []

    for (const check of plan.selected) {
      const executable = Object.keys(runtime.policy.allowedExecutables).find(
        (candidate) => path.basename(candidate) === check.executableName
      )
      const executableDigest = executable
        ? runtime.policy.allowedExecutables[executable]?.[0]
        : undefined

      if (!executable || !executableDigest) {
        results.push({
          id: check.id,
          status: "blocked",
          command: displayCommand(check.argv),
          reason: `Trusted policy does not allow ${check.executableName} by absolute path and digest.`
        })
        continue
      }

      const argv = check.argv.slice(1) as [string, ...string[]]
      const requestBase = {
        id: check.id,
        executable,
        executableDigest,
        argv,
        shell: false as const,
        cwd: disposable.binding.root,
        environment: {},
        readRoots: [disposable.binding.root],
        writeRoots: [disposable.binding.root],
        networkOrigins: [],
        definitionSource: check.definitionSource,
        snapshotHeadSha: snapshot.headSha,
        snapshotScopeDigest: snapshot.scopeDigest,
        policyDigest: commandPolicyDigest(runtime.policy)
      }
      const request = {
        ...requestBase,
        requestDigest: commandRequestDigest(requestBase)
      }
      const result = await runtime.runner.run(request, {
        ...runtime.policy,
        verifiedSnapshot: disposable.binding
      })

      results.push({
        id: check.id,
        status: result.status,
        command: displayCommand(check.argv),
        reason: result.reason,
        ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode })
      })
    }

    return results
  } finally {
    await disposable.dispose()
  }
}
