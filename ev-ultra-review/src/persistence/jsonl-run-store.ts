import { open, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { canonicalDigest } from "../security/canonical-digest.js";
import { WORKFLOW_VERSION, initialState, type ReviewState } from "../domain/workflow.js";
import { replay } from "../orchestrator/reducer.js";
import type { Artifact } from "../domain/artifacts.js";
import type { NewRunEvent, RunEvent } from "../domain/events.js";

export class LedgerCorruption extends Error {
  override name = "LedgerCorruption";
}

export class JsonlRunStore {
  readonly runsRoot: string;

  constructor(readonly repositoryRoot: string) {
    this.runsRoot = path.join(repositoryRoot, ".ev-ultra-review", "runs");
  }

  runDir(runId: string): string {
    if (!/^[a-zA-Z0-9._-]+$/.test(runId)) {
      throw new Error("Invalid run ID");
    }

    return path.join(this.runsRoot, runId);
  }

  async initialize(runId: string): Promise<void> {
    const dir = this.runDir(runId);

    await mkdir(path.join(dir, "artifacts"), { recursive: true, mode: 0o700 });
  }

  async putArtifact<T>(runId: string, kind: string, value: T): Promise<Artifact<T>> {
    await this.initialize(runId);
    const digest = canonicalDigest.json(`ev.artifact.${kind}.v1`, value, "ev.artifact.v1");
    const artifact = { artifactId: digest, schemaVersion: 1, kind, value, digest };
    const destination = path.join(this.runDir(runId), "artifacts", `${digest}.json`);

    try {
      await stat(destination);
    } catch {
      const temp = `${destination}.${process.pid}.tmp`;

      await writeFile(temp, `${JSON.stringify(artifact)}\n`, { mode: 0o600 });
      await rename(temp, destination);
    }

    return artifact;
  }

  async getArtifact<T = unknown>(runId: string, artifactId: string): Promise<Artifact<T>> {
    const artifact = JSON.parse(
      await readFile(path.join(this.runDir(runId), "artifacts", `${artifactId}.json`), "utf8")
    ) as Artifact<T>;

    if (
      artifact.artifactId !== artifactId ||
      canonicalDigest.json(`ev.artifact.${artifact.kind}.v1`, artifact.value, "ev.artifact.v1") !==
        artifact.digest
    ) {
      throw new LedgerCorruption("Artifact digest mismatch");
    }

    return artifact;
  }

  async events(runId: string): Promise<RunEvent[]> {
    const ledger = path.join(this.runDir(runId), "events.jsonl");
    let text: string;

    try {
      text = await readFile(ledger, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }

      throw error;
    }

    const events = text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as RunEvent);
    let previous = "GENESIS";

    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];

      if (!event) {
        throw new LedgerCorruption("Missing event");
      }

      const { eventDigest: supplied, ...unsigned } = event;

      if (
        event.sequence !== index + 1 ||
        event.previousEventDigest !== previous ||
        canonicalDigest.json("ev.event.v1", unsigned, "ev.event.v1") !== supplied
      ) {
        throw new LedgerCorruption(`Invalid event at sequence ${index + 1}`);
      }

      for (const id of event.artifactIds) {
        await this.getArtifact(runId, id);
      }

      previous = supplied;
    }

    const head = JSON.parse(
      await readFile(path.join(this.runDir(runId), "ledger-head.json"), "utf8")
    ) as { sequence: number; eventDigest: string };

    if (head.sequence !== events.length || head.eventDigest !== previous) {
      throw new LedgerCorruption("Ledger checkpoint mismatch or suffix rollback");
    }

    replay(runId, events);

    return events;
  }

  async state(runId: string): Promise<ReviewState> {
    const events = await this.events(runId);

    return events.length ? replay(runId, events) : initialState(runId);
  }

  async append(runId: string, input: NewRunEvent): Promise<RunEvent> {
    await this.initialize(runId);
    const dir = this.runDir(runId);
    const lockPath = path.join(dir, "run.lock");
    let lock;

    try {
      lock = await open(lockPath, "wx", 0o600);
    } catch {
      throw new Error("Run store lock unavailable");
    }

    try {
      const existing = await this.eventsIfInitialized(runId);
      const previous = existing.at(-1)?.eventDigest ?? "GENESIS";
      const base = {
        ...input,
        schemaVersion: 1 as const,
        workflowVersion: WORKFLOW_VERSION,
        sequence: existing.length + 1,
        timestamp: new Date().toISOString(),
        previousEventDigest: previous
      };
      const event = {
        ...base,
        eventDigest: canonicalDigest.json("ev.event.v1", base, "ev.event.v1")
      } satisfies RunEvent;

      replay(runId, [...existing, event]);
      const ledger = await open(path.join(dir, "events.jsonl"), "a", 0o600);

      try {
        await ledger.write(`${JSON.stringify(event)}\n`);
        await ledger.sync();
      } finally {
        await ledger.close();
      }

      await this.atomicJson(path.join(dir, "ledger-head.json"), {
        sequence: event.sequence,
        eventDigest: event.eventDigest
      });
      await this.atomicJson(path.join(dir, "state.json"), replay(runId, [...existing, event]));

      return event;
    } finally {
      await lock.close();
      await import("node:fs/promises").then(({ unlink }) =>
        unlink(lockPath).catch(() => undefined)
      );
    }
  }

  private async eventsIfInitialized(runId: string): Promise<RunEvent[]> {
    try {
      return await this.events(runId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }

      throw error;
    }
  }

  private async atomicJson(destination: string, value: unknown): Promise<void> {
    const temp = `${destination}.${process.pid}.tmp`;
    const handle = await open(temp, "w", 0o600);

    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }

    await rename(temp, destination);
    const dir = await open(path.dirname(destination), "r");

    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  }
}
