import { mkdtemp, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { OperationalLogger } from "./operational-logger.js"

describe("operational logger", () => {
  it("writes redacted JSONL records without retaining a detected secret", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-logger-"))
    const logger = new OperationalLogger(root)

    await logger.log({
      level: "warn",
      code: "provider_blocked",
      message: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz"
    })
    const output = await readFile(path.join(root, "logs.jsonl"), "utf8")

    expect(output).toContain("[REDACTED]")
    expect(output).not.toContain("abcdefghijklmnopqrstuvwxyz")
  })
})
