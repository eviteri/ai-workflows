import { mkdir, mkdtemp, rename, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { PlatformRunLockProvider } from "./run-lock.js"

const runDirectory = async (): Promise<string> => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ev-run-lock-"))
  const run = path.join(root, "run")

  await mkdir(run, { mode: 0o700 })

  return run
}

describe("PlatformRunLockProvider", () => {
  it("uses an OS advisory lock and becomes reusable after holder release", async () => {
    const directory = await runDirectory()
    const provider = new PlatformRunLockProvider()
    const first = await provider.acquire(directory)

    await expect(provider.acquire(directory)).rejects.toThrow("Run store lock unavailable")
    await provider.release(first)
    const next = await provider.acquire(directory)

    await expect(provider.assertHeld(next)).resolves.toBeUndefined()
    await provider.release(next)
  })

  it("fails closed when the visible lock path is replaced", async () => {
    const directory = await runDirectory()
    const provider = new PlatformRunLockProvider()
    const lease = await provider.acquire(directory)

    await rename(lease.lockPath, `${lease.lockPath}.replaced`)
    await writeFile(lease.lockPath, "replacement", { mode: 0o600 })

    await expect(provider.assertHeld(lease)).rejects.toThrow("replaced")
    await provider.release(lease)
  })
})
