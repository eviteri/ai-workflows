import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { ReviewService } from "./orchestrator.js"
const exec = promisify(execFile)

describe("local review", () => {
  it("finalizes all eight stages and reports a rule-backed changed secret", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-review-"))

    await exec("git", ["init", root])
    await exec("git", ["-C", root, "config", "user.email", "test@example.com"])
    await exec("git", ["-C", root, "config", "user.name", "Test"])
    await writeFile(path.join(root, "app.ts"), "export const value = 1;\n")
    await exec("git", ["-C", root, "add", "app.ts"])
    await exec("git", ["-C", root, "commit", "-m", "base"])
    await writeFile(
      path.join(root, "app.ts"),
      "export const value = 1;\nexport const apiKey = 'abcdefghijklmnop';\n"
    )
    const service = new ReviewService(root)
    const result = await service.reviewLocal({ kind: "working_tree" })

    expect(result.findings).toHaveLength(1)
    const events = await service.store.events(result.runId)
    const logs = (
      await readFile(path.join(service.store.runDir(result.runId), "logs.jsonl"), "utf8")
    )
      .trim()
      .split("\n")

    expect((await service.store.state(result.runId)).finalized).toBe(true)
    expect(logs).toHaveLength(events.length)
    expect(result.coverage.dimensions).toBeGreaterThanOrEqual(8)
  })
})
