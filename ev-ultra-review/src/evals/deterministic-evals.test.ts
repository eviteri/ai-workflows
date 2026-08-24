import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { runDeterministicEvals } from "./deterministic-evals.js"

describe("runDeterministicEvals", () => {
  it("writes an inspectable passing deterministic qualification bundle", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-evals-"))
    const summary = await runDeterministicEvals(root)
    const persisted: unknown = JSON.parse(
      await readFile(path.join(summary.resultDirectory, "summary.json"), "utf8")
    )

    expect(summary).toMatchObject({
      deterministicQualification: "passed",
      liveModelQualification: "not_run",
      failed: 0
    })
    expect(persisted).toEqual(summary)
    expect(summary.scenarios).toBeGreaterThanOrEqual(20)
  })
})
