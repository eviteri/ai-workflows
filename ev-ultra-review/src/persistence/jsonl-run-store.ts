import { randomUUID } from "node:crypto"
import { open, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { canonicalDigest } from "../security/canonical-digest.js"
import { WORKFLOW_VERSION, initialState, type ReviewState } from "../domain/workflow.js"
import { replay } from "../orchestrator/reducer.js"
import type { Artifact } from "../domain/artifacts.js"
import type { NewRunEvent, RunEvent } from "../domain/events.js"
import { PlatformRunLockProvider, type RunLockLease } from "./run-lock.js"

export class LedgerCorruption extends Error {
  override name = "LedgerCorruption"
}

export type RunStoreDurabilityCheckpoint =
  | "after_file_write_before_sync"
  | "after_file_sync_before_rename"
  | "after_file_rename_before_directory_sync"
  | "after_directory_sync"
  | "after_event_sync_before_head"
  | "after_head_sync_before_state"
  | "after_state_sync"

export type RunStoreFileRole = "artifact" | "run_file" | "ledger_head" | "state_projection"

export type RunStoreFaultInjector = (
  checkpoint: RunStoreDurabilityCheckpoint,
  context: {
    runId: string
    fileRole?: RunStoreFileRole
    sequence?: number
    eventType?: RunEvent["type"]
  }
) => void | Promise<void>

export class JsonlRunStore {
  readonly runsRoot: string
  private activeLock: RunLockLease | undefined
  private activeLockRunId: string | undefined
  private releaseTimer: NodeJS.Timeout | undefined
  private appendInProgress = false

  constructor(
    readonly repositoryRoot: string,
    private readonly lockProvider = new PlatformRunLockProvider(),
    private readonly faultInjector?: RunStoreFaultInjector
  ) {
    this.runsRoot = path.join(repositoryRoot, ".ev-ultra-review", "runs")
  }

  runDir(runId: string): string {
    if (!/^[a-zA-Z0-9._-]+$/.test(runId)) {
      throw new Error("Invalid run ID")
    }

    return path.join(this.runsRoot, runId)
  }

  async initialize(runId: string): Promise<void> {
    const dir = this.runDir(runId)

    await mkdir(path.join(dir, "artifacts"), { recursive: true, mode: 0o700 })
  }

  async putArtifact<T>(runId: string, kind: string, value: T): Promise<Artifact<T>> {
    await this.initialize(runId)
    const digest = canonicalDigest.json(`ev.artifact.${kind}.v1`, value, "ev.artifact.v1")
    const artifact = { artifactId: digest, schemaVersion: 1, kind, value, digest }
    const destination = path.join(this.runDir(runId), "artifacts", `${digest}.json`)

    try {
      await stat(destination)
      await this.getArtifact(runId, digest)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error
      }

      await this.atomicJson(destination, artifact, { runId, fileRole: "artifact" })
    }

    return artifact
  }

  async writeRunFile(runId: string, fileName: string, value: string): Promise<string> {
    if (!/^[a-zA-Z0-9._-]+$/.test(fileName)) {
      throw new Error("Invalid run file name")
    }

    await this.initialize(runId)
    const destination = path.join(this.runDir(runId), fileName)

    await this.atomicText(destination, value, { runId, fileRole: "run_file" })

    return destination
  }

  async getArtifact<T = unknown>(runId: string, artifactId: string): Promise<Artifact<T>> {
    const artifact = JSON.parse(
      await readFile(path.join(this.runDir(runId), "artifacts", `${artifactId}.json`), "utf8")
    ) as Artifact<T>

    if (
      artifact.artifactId !== artifactId ||
      canonicalDigest.json(`ev.artifact.${artifact.kind}.v1`, artifact.value, "ev.artifact.v1") !==
        artifact.digest
    ) {
      throw new LedgerCorruption("Artifact digest mismatch")
    }

    return artifact
  }

  async events(runId: string): Promise<RunEvent[]> {
    const ledger = path.join(this.runDir(runId), "events.jsonl")
    let text: string

    try {
      text = await readFile(ledger, "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return []
      }

      throw error
    }

    const events = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RunEvent)

    await this.validateEventStream(runId, events)
    const previous = events.at(-1)?.eventDigest ?? "GENESIS"

    const head = JSON.parse(
      await readFile(path.join(this.runDir(runId), "ledger-head.json"), "utf8")
    ) as { sequence: number; eventDigest: string }

    if (head.sequence !== events.length || head.eventDigest !== previous) {
      throw new LedgerCorruption("Ledger checkpoint mismatch or suffix rollback")
    }

    replay(runId, events)

    return events
  }

  async recover(runId: string): Promise<{
    recovered: boolean
    adoptedEvents: number
    quarantinedBytes: number
  }> {
    await this.initialize(runId)
    const directory = this.runDir(runId)
    const lock = await this.acquireLock(runId, directory)

    try {
      await this.lockProvider.assertHeld(lock)
      const ledgerPath = path.join(directory, "events.jsonl")
      const text = await readFile(ledgerPath, "utf8")
      const lines = text.split("\n")
      const endedWithNewline = text.endsWith("\n")
      const events: RunEvent[] = []
      let quarantined = ""

      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]

        if (!line) {
          continue
        }

        try {
          events.push(JSON.parse(line) as RunEvent)
        } catch (error) {
          const isFinalFragment = index === lines.length - 1 && !endedWithNewline

          if (!isFinalFragment) {
            throw new LedgerCorruption(
              `Unparseable complete ledger event at line ${index + 1}: ${error instanceof Error ? error.message : "invalid JSON"}`
            )
          }

          quarantined = line
        }
      }

      await this.validateEventStream(runId, events)
      let head: { sequence: number; eventDigest: string }

      try {
        head = JSON.parse(await readFile(path.join(directory, "ledger-head.json"), "utf8")) as {
          sequence: number
          eventDigest: string
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error
        }

        head = { sequence: 0, eventDigest: "GENESIS" }
      }

      if (
        head.sequence > events.length ||
        (head.sequence === 0
          ? head.eventDigest !== "GENESIS"
          : events[head.sequence - 1]?.eventDigest !== head.eventDigest)
      ) {
        throw new LedgerCorruption("Ledger checkpoint does not identify a valid event prefix")
      }

      const adoptedEvents = events.length - head.sequence

      if (!adoptedEvents && !quarantined) {
        return { recovered: false, adoptedEvents: 0, quarantinedBytes: 0 }
      }

      if (quarantined) {
        const quarantinePath = path.join(directory, `events.torn.${Date.now()}.${randomUUID()}.bin`)

        await writeFile(quarantinePath, Buffer.from(quarantined, "utf8"), { mode: 0o600 })
        await this.atomicText(
          ledgerPath,
          events.map((event) => JSON.stringify(event)).join("\n") + "\n"
        )
      }

      const finalDigest = events.at(-1)?.eventDigest ?? "GENESIS"

      await this.atomicJson(path.join(directory, "ledger-head.json"), {
        sequence: events.length,
        eventDigest: finalDigest
      })
      const recoveryArtifact = await this.putArtifact(runId, "ledger-recovery", {
        adoptedEvents,
        quarantinedBytes: Buffer.byteLength(quarantined, "utf8"),
        recoveredThroughSequence: events.length,
        recoveredHeadDigest: finalDigest
      })
      const state = events.length ? replay(runId, events) : initialState(runId)

      await this.append(runId, {
        runId,
        reviewRevision: state.reviewRevision,
        stepId: "recovery",
        attempt: 1,
        attemptEpoch: 1,
        fencingToken: lock.fencingToken,
        type: "ledger_recovered",
        payloadArtifactId: recoveryArtifact.artifactId,
        artifactIds: [recoveryArtifact.artifactId],
        payloadDigest: recoveryArtifact.digest
      })

      return {
        recovered: true,
        adoptedEvents,
        quarantinedBytes: Buffer.byteLength(quarantined, "utf8")
      }
    } finally {
      if (this.activeLock) {
        this.scheduleLockRelease()
      }
    }
  }

  private async validateEventStream(runId: string, events: RunEvent[]): Promise<void> {
    let previous = "GENESIS"

    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]

      if (!event) {
        throw new LedgerCorruption("Missing event")
      }

      const { eventDigest: supplied, ...unsigned } = event

      if (
        event.sequence !== index + 1 ||
        event.previousEventDigest !== previous ||
        canonicalDigest.json("ev.event.v1", unsigned, "ev.event.v1") !== supplied
      ) {
        throw new LedgerCorruption(`Invalid event at sequence ${index + 1}`)
      }

      await this.validateEventReferences(runId, event)

      previous = supplied
    }
  }

  async state(runId: string): Promise<ReviewState> {
    const events = await this.events(runId)

    return events.length ? replay(runId, events) : initialState(runId)
  }

  async rebuildState(runId: string): Promise<ReviewState> {
    await this.initialize(runId)
    const lock = await this.acquireLock(runId, this.runDir(runId))

    try {
      await this.lockProvider.assertHeld(lock)
      const state = await this.state(runId)

      await this.atomicJson(path.join(this.runDir(runId), "state.json"), state)

      return state
    } finally {
      this.scheduleLockRelease()
    }
  }

  async append(runId: string, input: NewRunEvent): Promise<RunEvent> {
    if (this.appendInProgress) {
      throw new Error("Concurrent appends through one run store instance are not supported")
    }

    this.appendInProgress = true

    try {
      await this.initialize(runId)
      const dir = this.runDir(runId)
      const lock = await this.acquireLock(runId, dir)

      await this.lockProvider.assertHeld(lock)
      const existing = await this.eventsIfInitialized(runId)
      const previous = existing.at(-1)?.eventDigest ?? "GENESIS"
      const base = {
        ...input,
        fencingToken: lock.fencingToken,
        schemaVersion: 1 as const,
        workflowVersion: WORKFLOW_VERSION,
        sequence: existing.length + 1,
        timestamp: new Date().toISOString(),
        previousEventDigest: previous
      }
      const event = {
        ...base,
        eventDigest: canonicalDigest.json("ev.event.v1", base, "ev.event.v1")
      } satisfies RunEvent

      await this.validateEventReferences(runId, event)
      replay(runId, [...existing, event])
      const ledger = await open(path.join(dir, "events.jsonl"), "a", 0o600)

      try {
        await this.lockProvider.assertHeld(lock)
        await ledger.write(`${JSON.stringify(event)}\n`)
        await ledger.sync()
      } finally {
        await ledger.close()
      }

      await this.faultInjector?.("after_event_sync_before_head", {
        runId,
        sequence: event.sequence,
        eventType: event.type
      })

      await this.atomicJson(
        path.join(dir, "ledger-head.json"),
        {
          sequence: event.sequence,
          eventDigest: event.eventDigest
        },
        {
          runId,
          fileRole: "ledger_head",
          sequence: event.sequence,
          eventType: event.type
        }
      )

      await this.faultInjector?.("after_head_sync_before_state", {
        runId,
        sequence: event.sequence,
        eventType: event.type
      })

      await this.atomicJson(path.join(dir, "state.json"), replay(runId, [...existing, event]), {
        runId,
        fileRole: "state_projection",
        sequence: event.sequence,
        eventType: event.type
      })

      await this.faultInjector?.("after_state_sync", {
        runId,
        sequence: event.sequence,
        eventType: event.type
      })

      return event
    } finally {
      this.appendInProgress = false

      if (this.activeLock) {
        this.scheduleLockRelease()
      }
    }
  }

  private async acquireLock(runId: string, runDirectory: string): Promise<RunLockLease> {
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer)
      this.releaseTimer = undefined
    }

    if (this.activeLock && this.activeLockRunId === runId) {
      await this.lockProvider.assertHeld(this.activeLock)

      return this.activeLock
    }

    if (this.activeLock) {
      const previous = this.activeLock

      this.activeLock = undefined
      this.activeLockRunId = undefined
      await this.lockProvider.release(previous)
    }

    this.activeLock = await this.lockProvider.acquire(runDirectory)
    this.activeLockRunId = runId

    return this.activeLock
  }

  private scheduleLockRelease(): void {
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer)
    }

    this.releaseTimer = setTimeout(() => {
      const lease = this.activeLock

      this.activeLock = undefined
      this.activeLockRunId = undefined
      this.releaseTimer = undefined

      if (lease) {
        void this.lockProvider.release(lease)
      }
    }, 25)
  }

  private async eventsIfInitialized(runId: string): Promise<RunEvent[]> {
    try {
      return await this.events(runId)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return []
      }

      throw error
    }
  }

  private async validateEventReferences(runId: string, event: RunEvent): Promise<void> {
    const artifacts = new Map(
      await Promise.all(
        event.artifactIds.map(async (artifactId) => {
          const artifact = await this.getArtifact(runId, artifactId)

          return [artifactId, artifact] as const
        })
      )
    )

    if (event.payloadArtifactId) {
      const payload = artifacts.get(event.payloadArtifactId)

      if (!payload || payload.digest !== event.payloadDigest) {
        throw new LedgerCorruption("Event payload artifact reference or digest mismatch")
      }
    }
  }

  private async atomicJson(
    destination: string,
    value: unknown,
    faultContext?: Parameters<RunStoreFaultInjector>[1]
  ): Promise<void> {
    await this.atomicText(destination, `${JSON.stringify(value, null, 2)}\n`, faultContext)
  }

  private async atomicText(
    destination: string,
    value: string,
    faultContext?: Parameters<RunStoreFaultInjector>[1]
  ): Promise<void> {
    const temp = `${destination}.${process.pid}.tmp`
    const handle = await open(temp, "w", 0o600)

    try {
      await handle.writeFile(value)

      if (faultContext) {
        await this.faultInjector?.("after_file_write_before_sync", faultContext)
      }

      await handle.sync()

      if (faultContext) {
        await this.faultInjector?.("after_file_sync_before_rename", faultContext)
      }
    } finally {
      await handle.close()
    }

    await rename(temp, destination)

    if (faultContext) {
      await this.faultInjector?.("after_file_rename_before_directory_sync", faultContext)
    }

    const dir = await open(path.dirname(destination), "r")

    try {
      await dir.sync()

      if (faultContext) {
        await this.faultInjector?.("after_directory_sync", faultContext)
      }
    } finally {
      await dir.close()
    }
  }
}
