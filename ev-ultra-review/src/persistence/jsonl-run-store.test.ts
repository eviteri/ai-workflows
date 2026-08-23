import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonlRunStore, LedgerCorruption } from "./jsonl-run-store.js";
describe("JSONL run store", () => {
  it("replays typed artifacts and detects suffix rollback", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-"));
    const store = new JsonlRunStore(root);
    const artifact = await store.putArtifact("run", "bootstrap", { source: "test" });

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
    });
    expect(await store.events("run")).toHaveLength(1);
    const ledger = path.join(store.runDir("run"), "events.jsonl");

    await writeFile(ledger, "");
    await expect(store.events("run")).rejects.toBeInstanceOf(LedgerCorruption);
  });
  it("detects event editing", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "ev-store-"));
    const store = new JsonlRunStore(root);
    const artifact = await store.putArtifact("run", "bootstrap", {});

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
    });
    const ledger = path.join(store.runDir("run"), "events.jsonl");
    const text = await readFile(ledger, "utf8");

    await writeFile(ledger, text.replace("bootstrap_planned", "run_cancelled"));
    await expect(store.events("run")).rejects.toBeInstanceOf(LedgerCorruption);
  });
});
