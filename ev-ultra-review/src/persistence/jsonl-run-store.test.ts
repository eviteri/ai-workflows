import { appendFile, mkdtemp, readFile, readdir, unlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { JsonlRunStore, LedgerCorruption } from "./jsonl-run-store.js"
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
})
