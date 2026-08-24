import { describe, expect, it } from "vitest"
import type { SnapshotFileRecord } from "../sources/local-git.js"
import { planRepositoryChecks } from "./check-planner.js"

const file = (path: string, body: string): SnapshotFileRecord => ({
  path,
  digest: "a".repeat(64),
  mode: 0o100644,
  size: Buffer.byteLength(body),
  symlink: false,
  bytesBase64url: Buffer.from(body).toString("base64url")
})

describe("planRepositoryChecks", () => {
  it("selects narrow manifest-backed checks without treating scripts as trusted", () => {
    const plan = planRepositoryChecks([
      file(
        "packages/api/package.json",
        JSON.stringify({ scripts: { test: "vitest", typecheck: "tsc --noEmit", lint: "eslint ." } })
      )
    ])

    expect(plan.selected.map((item) => item.argv)).toEqual(
      expect.arrayContaining([
        ["npm", "--prefix", "packages/api", "run", "test"],
        ["npm", "--prefix", "packages/api", "run", "typecheck"],
        ["npm", "--prefix", "packages/api", "run", "lint"]
      ])
    )
    expect(plan.selected.every((item) => item.definitionSource === "pr_head_proposal")).toBe(true)
  })

  it("plans conventional Go, Java, and Python package tests deterministically", () => {
    const plan = planRepositoryChecks([
      file("go.mod", "module example"),
      file("pom.xml", "<project/>"),
      file("pyproject.toml", "[project]")
    ])

    expect(plan.selected.map((item) => item.argv)).toEqual(
      expect.arrayContaining([
        ["go", "test", "./..."],
        ["mvn", "test"],
        ["python", "-m", "pytest"]
      ])
    )
  })
})
