import path from "node:path"
import type { SnapshotFileRecord } from "../sources/local-git.js"
import { canonicalDigest } from "../security/canonical-digest.js"

export interface PlannedCheck {
  id: string
  purpose: "targeted_test" | "typecheck" | "lint" | "package_test"
  executableName: string
  argv: [string, ...string[]]
  definitionSource: "pr_head_proposal"
  reason: string
}

export interface CheckPlan {
  selected: PlannedCheck[]
  omitted: Array<{ kind: string; reason: string }>
  planDigest: string
}

const fileText = (file: SnapshotFileRecord): string =>
  Buffer.from(file.bytesBase64url, "base64url").toString("utf8")

const addCheck = (
  selected: PlannedCheck[],
  purpose: PlannedCheck["purpose"],
  executableName: string,
  argv: [string, ...string[]],
  reason: string
): void => {
  const base = {
    purpose,
    executableName,
    argv,
    definitionSource: "pr_head_proposal" as const,
    reason
  }

  selected.push({
    ...base,
    id: canonicalDigest.json("ev.planned-check.v1", base)
  })
}

export const planRepositoryChecks = (files: SnapshotFileRecord[]): CheckPlan => {
  const selected: PlannedCheck[] = []
  const omitted: CheckPlan["omitted"] = []
  const paths = new Set(files.map((file) => file.path))
  const packageFiles = files.filter((file) => path.posix.basename(file.path) === "package.json")

  for (const file of packageFiles) {
    let scripts: Record<string, unknown>

    try {
      const parsed = JSON.parse(fileText(file)) as { scripts?: unknown }

      scripts =
        parsed.scripts && typeof parsed.scripts === "object"
          ? (parsed.scripts as Record<string, unknown>)
          : {}
    } catch {
      omitted.push({ kind: `npm:${file.path}`, reason: "package.json is not valid JSON" })
      continue
    }

    const root = path.posix.dirname(file.path)
    const prefix = root === "." ? [] : ["--prefix", root]

    for (const [script, purpose] of [
      ["test", "targeted_test"],
      ["typecheck", "typecheck"],
      ["lint", "lint"]
    ] as const) {
      if (typeof scripts[script] === "string") {
        addCheck(
          selected,
          purpose,
          "npm",
          ["npm", ...prefix, "run", script],
          `Repository manifest proposes the ${script} script.`
        )
      } else {
        omitted.push({ kind: `npm:${root}:${script}`, reason: `No ${script} script is declared.` })
      }
    }
  }

  if (paths.has("go.mod")) {
    addCheck(selected, "package_test", "go", ["go", "test", "./..."], "go.mod is present.")
  }

  if (paths.has("pom.xml")) {
    addCheck(selected, "package_test", "mvn", ["mvn", "test"], "pom.xml is present.")
  }

  if (
    paths.has("pyproject.toml") ||
    [...paths].some((item) => /^requirements.*\.txt$/u.test(item))
  ) {
    addCheck(
      selected,
      "package_test",
      "python",
      ["python", "-m", "pytest"],
      "A Python project manifest is present."
    )
  }

  if (!selected.length) {
    omitted.push({
      kind: "repository",
      reason: "No supported manifest proposed a targeted repository check."
    })
  }

  const normalized = {
    selected: selected.sort((left, right) => {
      const priority: Record<PlannedCheck["purpose"], number> = {
        targeted_test: 0,
        typecheck: 1,
        lint: 2,
        package_test: 3
      }

      return (
        priority[left.purpose] - priority[right.purpose] ||
        left.argv.join("\0").localeCompare(right.argv.join("\0"), "en")
      )
    }),
    omitted: omitted.sort((left, right) => left.kind.localeCompare(right.kind, "en"))
  }

  return {
    ...normalized,
    planDigest: canonicalDigest.json("ev.check-plan.v1", normalized)
  }
}
