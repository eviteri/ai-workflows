import { execFile } from "node:child_process"
import { appendFile, mkdtemp, readFile, readdir, unlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import {
  JsonlRunStore,
  LedgerCorruption,
  type RunStoreDurabilityCheckpoint
} from "./jsonl-run-store.js"

const execFileAsync = promisify(execFile)

describe("JSONL run store", () => {
  it("replays typed artifacts and detects suffix rollback", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-"))
    const store = new JsonlRunStore(root)
    const artifact = await store.putArtifact("run", "bootstrap", { source: "test" })

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "f",
      type: "bootstrap_planned",
      payloadArtifactId: artifact.artifactId,
      artifactIds: [artifact.artifactId],
      payloadDigest: artifact.digest
    })
    expect(await store.events("run")).toHaveLength(1)
    const ledger = path.join(store.runDir("run"), "events.jsonl")

    await writeFile(ledger, "")
    await expect(store.events("run")).rejects.toBeInstanceOf(LedgerCorruption)
  })
  it("detects event editing", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-"))
    const store = new JsonlRunStore(root)
    const artifact = await store.putArtifact("run", "bootstrap", {})

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "f",
      type: "bootstrap_planned",
      artifactIds: [artifact.artifactId],
      payloadDigest: artifact.digest
    })
    const ledger = path.join(store.runDir("run"), "events.jsonl")
    const text = await readFile(ledger, "utf8")

    await writeFile(ledger, text.replace("bootstrap_planned", "run_cancelled"))
    await expect(store.events("run")).rejects.toBeInstanceOf(LedgerCorruption)
  })

  it("never overwrites a corrupted immutable artifact", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-artifact-"))
    const store = new JsonlRunStore(root)
    const artifact = await store.putArtifact("run", "immutable", { value: 1 })
    const artifactPath = path.join(store.runDir("run"), "artifacts", `${artifact.artifactId}.json`)

    await writeFile(artifactPath, '{"corrupted":true}\n')

    await expect(store.putArtifact("run", "immutable", { value: 1 })).rejects.toBeInstanceOf(
      LedgerCorruption
    )
    expect(await readFile(artifactPath, "utf8")).toBe('{"corrupted":true}\n')
  })

  it("rebuilds a deleted disposable state projection from ledger truth", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-state-"))
    const store = new JsonlRunStore(root)
    const artifact = await store.putArtifact("run", "bootstrap", {})

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "ignored",
      type: "bootstrap_planned",
      artifactIds: [artifact.artifactId],
      payloadDigest: artifact.digest
    })
    const statePath = path.join(store.runDir("run"), "state.json")

    await unlink(statePath)
    await expect(store.rebuildState("run")).resolves.toMatchObject({ bootstrap: "planned" })
    expect(JSON.parse(await readFile(statePath, "utf8"))).toMatchObject({ bootstrap: "planned" })
  })

  it("adopts a complete valid event flushed after the old checkpoint", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-recovery-"))
    const store = new JsonlRunStore(root)
    const bootstrap = await store.putArtifact("run", "bootstrap", {})

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "ignored",
      type: "bootstrap_planned",
      artifactIds: [bootstrap.artifactId],
      payloadDigest: bootstrap.digest
    })
    const headPath = path.join(store.runDir("run"), "ledger-head.json")
    const oldHead = await readFile(headPath, "utf8")
    const title = await store.putArtifact("run", "title", {})

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "ignored",
      type: "jira_title_decided",
      artifactIds: [title.artifactId],
      payloadDigest: title.digest
    })
    await writeFile(headPath, oldHead)

    await expect(store.events("run")).rejects.toThrow("checkpoint")
    await expect(store.recover("run")).resolves.toMatchObject({
      recovered: true,
      adoptedEvents: 1,
      quarantinedBytes: 0
    })
    expect((await store.events("run")).map((event) => event.type)).toEqual([
      "bootstrap_planned",
      "jira_title_decided",
      "ledger_recovered"
    ])
  })

  it("quarantines only an unparseable final crash fragment", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-torn-"))
    const store = new JsonlRunStore(root)
    const bootstrap = await store.putArtifact("run", "bootstrap", {})

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "ignored",
      type: "bootstrap_planned",
      artifactIds: [bootstrap.artifactId],
      payloadDigest: bootstrap.digest
    })
    await appendFile(path.join(store.runDir("run"), "events.jsonl"), '{"torn":')
    const recovery = await store.recover("run")
    const files = await readdir(store.runDir("run"))

    expect(recovery.quarantinedBytes).toBeGreaterThan(0)
    expect(files.some((file) => file.startsWith("events.torn.") && file.endsWith(".bin"))).toBe(
      true
    )
    expect((await store.events("run")).at(-1)?.type).toBe("ledger_recovered")
  })

  it("recovers a valid first event when its initial checkpoint was never created", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-initial-recovery-"))
    const store = new JsonlRunStore(root)
    const bootstrap = await store.putArtifact("run", "bootstrap", {})

    await store.append("run", {
      runId: "run",
      reviewRevision: 1,
      stepId: "bootstrap",
      attempt: 1,
      attemptEpoch: 1,
      fencingToken: "ignored",
      type: "bootstrap_planned",
      artifactIds: [bootstrap.artifactId],
      payloadDigest: bootstrap.digest
    })
    await unlink(path.join(store.runDir("run"), "ledger-head.json"))

    await expect(store.recover("run")).resolves.toMatchObject({
      recovered: true,
      adoptedEvents: 1
    })
    expect((await store.events("run")).at(-1)?.type).toBe("ledger_recovered")
  })

  it("survives subprocess crashes at every durable append checkpoint used by publication", async () => {
    const checkpoints: RunStoreDurabilityCheckpoint[] = [
      "after_event_sync_before_head",
      "after_head_sync_before_state",
      "after_state_sync"
    ]
    const moduleUrl = pathToFileURL(path.resolve("dist/core.js")).href

    for (const checkpoint of checkpoints) {
      const root = await mkdtemp(path.join(os.tmpdir(), `ev-store-crash-${checkpoint}-`))
      const childSource = `
import { JsonlRunStore } from ${JSON.stringify(moduleUrl)}
const store = new JsonlRunStore(
  ${JSON.stringify(root)},
  undefined,
  async (checkpoint) => {
    if (checkpoint === ${JSON.stringify(checkpoint)}) process.exit(91)
  }
)
const artifact = await store.putArtifact("run", "bootstrap", { source: "fault-test" })
await store.append("run", {
  runId: "run",
  reviewRevision: 1,
  stepId: "bootstrap",
  attempt: 1,
  attemptEpoch: 1,
  fencingToken: "ignored",
  type: "bootstrap_planned",
  artifactIds: [artifact.artifactId],
  payloadArtifactId: artifact.artifactId,
  payloadDigest: artifact.digest
})
`
      let exitCode: number | undefined

      try {
        await execFileAsync(process.execPath, ["--input-type=module", "--eval", childSource])
      } catch (error) {
        exitCode = (error as { code?: number }).code
      }

      expect(exitCode).toBe(91)
      const reopened = new JsonlRunStore(root)

      if (checkpoint === "after_event_sync_before_head") {
        await expect(reopened.recover("run")).resolves.toMatchObject({
          recovered: true,
          adoptedEvents: 1
        })
      } else {
        await expect(reopened.events("run")).resolves.toHaveLength(1)
        await expect(reopened.rebuildState("run")).resolves.toMatchObject({ runId: "run" })
      }
    }
  }, 30_000)

  it("survives subprocess crashes around artifact and packet atomic replacement", async () => {
    const checkpoints: RunStoreDurabilityCheckpoint[] = [
      "after_file_write_before_sync",
      "after_file_sync_before_rename",
      "after_file_rename_before_directory_sync",
      "after_directory_sync"
    ]
    const moduleUrl = pathToFileURL(path.resolve("dist/core.js")).href

    for (const fileRole of ["artifact", "run_file"]) {
      for (const checkpoint of checkpoints) {
        const root = await mkdtemp(
          path.join(os.tmpdir(), `ev-store-atomic-${fileRole}-${checkpoint}-`)
        )
        const operation =
          fileRole === "artifact"
            ? 'await store.putArtifact("run", "publication-packet", { value: 1 })'
            : 'await store.writeRunFile("run", "publication-packet.json", "packet\\n")'
        const childSource = `
import { JsonlRunStore } from ${JSON.stringify(moduleUrl)}
const store = new JsonlRunStore(
  ${JSON.stringify(root)},
  undefined,
  async (seen, context) => {
    if (seen === ${JSON.stringify(checkpoint)} && context.fileRole === ${JSON.stringify(fileRole)}) {
      process.exit(92)
    }
  }
)
${operation}
`
        let exitCode: number | undefined

        try {
          await execFileAsync(process.execPath, ["--input-type=module", "--eval", childSource])
        } catch (error) {
          exitCode = (error as { code?: number }).code
        }

        expect(exitCode).toBe(92)
        const reopened = new JsonlRunStore(root)

        if (fileRole === "artifact") {
          await expect(
            reopened.putArtifact("run", "publication-packet", { value: 1 })
          ).resolves.toMatchObject({ kind: "publication-packet" })
        } else {
          const destination = await reopened.writeRunFile(
            "run",
            "publication-packet.json",
            "packet\n"
          )

          await expect(readFile(destination, "utf8")).resolves.toBe("packet\n")
        }
      }
    }
  }, 30_000)

  it("rejects every truncated immutable-artifact byte prefix without false success", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-artifact-bytes-"))
    const store = new JsonlRunStore(root)
    const artifact = await store.putArtifact("run", "byte-boundary", {
      value: "durable-publication-packet"
    })
    const artifactPath = path.join(store.runDir("run"), "artifacts", `${artifact.artifactId}.json`)
    const complete = await readFile(artifactPath)

    for (let byteLength = 0; byteLength < complete.byteLength - 1; byteLength += 1) {
      await writeFile(artifactPath, complete.subarray(0, byteLength))
      await expect(store.getArtifact("run", artifact.artifactId)).rejects.toThrow()
    }

    await writeFile(artifactPath, complete.subarray(0, complete.byteLength - 1))
    await expect(store.getArtifact("run", artifact.artifactId)).resolves.toEqual(artifact)

    await writeFile(artifactPath, complete)
    await expect(store.getArtifact("run", artifact.artifactId)).resolves.toEqual(artifact)
  })
})
