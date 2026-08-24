import { mkdir, open, readFile, rename } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { PlatformRunLockProvider } from "../persistence/run-lock.js"
import { canonicalDigest } from "../security/canonical-digest.js"
import {
  hostQualificationReportSchema,
  parseHostQualificationReport,
  type HostQualificationReport
} from "./host-qualification.js"

const historyEntryBaseSchema = z
  .object({
    sequence: z.number().int().positive(),
    previousDigest: z.union([z.literal("GENESIS"), z.string().length(64)]),
    recordedAt: z.iso.datetime(),
    report: hostQualificationReportSchema
  })
  .strict()

const historyEntrySchema = historyEntryBaseSchema
  .extend({ entryDigest: z.string().length(64) })
  .strict()

type HistoryEntry = z.infer<typeof historyEntrySchema>

export interface QualificationHistoryStatus {
  harness: "copilot" | "opencode"
  state: "missing" | "current" | "due_soon" | "expired"
  checkedAt: string
  daysRemaining?: number
  report?: HostQualificationReport
}

export interface QualificationPolicyBinding {
  harness: "copilot" | "opencode"
  requiredLevel: "contract_ready" | "non_production_live_qualified"
  qualificationDigest: string
}

export class QualificationHistory {
  readonly root: string

  constructor(
    repositoryRoot: string,
    private readonly lockProvider: Pick<
      PlatformRunLockProvider,
      "acquire" | "assertHeld" | "release"
    > = new PlatformRunLockProvider()
  ) {
    this.root = path.join(repositoryRoot, ".ev-ultra-review", "qualifications")
  }

  async record(
    value: unknown,
    recordedAt = new Date()
  ): Promise<{ entry: HistoryEntry; historyPath: string }> {
    const report = parseHostQualificationReport(value)
    const directory = this.directory(report.harness)

    await mkdir(directory, { recursive: true, mode: 0o700 })
    const lock = await this.lockProvider.acquire(directory)

    try {
      await this.lockProvider.assertHeld(lock)
      const entries = await this.entries(report.harness)
      const existing = entries.find(
        (entry) => entry.report.qualificationDigest === report.qualificationDigest
      )

      if (existing) {
        await this.atomicLatest(report.harness, entries.at(-1) ?? existing)

        return { entry: existing, historyPath: this.historyPath(report.harness) }
      }

      const base = {
        sequence: entries.length + 1,
        previousDigest: entries.at(-1)?.entryDigest ?? "GENESIS",
        recordedAt: recordedAt.toISOString(),
        report
      }
      const entry = historyEntrySchema.parse({
        ...base,
        entryDigest: canonicalDigest.json("ev.qualification-history-entry.v1", base)
      })
      const handle = await open(this.historyPath(report.harness), "a", 0o600)

      try {
        await handle.writeFile(`${JSON.stringify(entry)}\n`, "utf8")
        await handle.sync()
      } finally {
        await handle.close()
      }

      await this.atomicLatest(report.harness, entry)

      return { entry, historyPath: this.historyPath(report.harness) }
    } finally {
      await this.lockProvider.release(lock)
    }
  }

  async status(
    harness: "copilot" | "opencode",
    now = new Date()
  ): Promise<QualificationHistoryStatus> {
    const entry = (await this.entries(harness)).at(-1)
    const checkedAt = now.toISOString()

    if (!entry) {
      return { harness, state: "missing", checkedAt }
    }

    const remainingMs = new Date(entry.report.requalifyAfter).getTime() - now.getTime()
    const daysRemaining = Math.ceil(remainingMs / (24 * 60 * 60_000))
    const state = remainingMs <= 0 ? "expired" : daysRemaining <= 7 ? "due_soon" : "current"

    return { harness, state, checkedAt, daysRemaining, report: entry.report }
  }

  async assertCurrent(
    harness: "copilot" | "opencode",
    required: "contract_ready" | "non_production_live_qualified",
    now = new Date()
  ): Promise<QualificationHistoryStatus> {
    const status = await this.status(harness, now)
    const sufficient =
      status.report &&
      (required === "contract_ready" || status.report.status === "non_production_live_qualified")

    if (!sufficient || status.state === "missing" || status.state === "expired") {
      throw new Error(
        `Host qualification is ${status.state} or below required level ${required}; requalification is required`
      )
    }

    return status
  }

  async assertPolicyBinding(
    binding: QualificationPolicyBinding,
    now = new Date()
  ): Promise<QualificationHistoryStatus> {
    const status = await this.assertCurrent(binding.harness, binding.requiredLevel, now)

    if (status.report?.qualificationDigest !== binding.qualificationDigest) {
      throw new Error(
        "Automation policy qualification digest is not the current recorded qualification"
      )
    }

    return status
  }

  private directory(harness: "copilot" | "opencode"): string {
    return path.join(this.root, harness)
  }

  private historyPath(harness: "copilot" | "opencode"): string {
    return path.join(this.directory(harness), "history.jsonl")
  }

  private async entries(harness: "copilot" | "opencode"): Promise<HistoryEntry[]> {
    let text: string

    try {
      text = await readFile(this.historyPath(harness), "utf8")
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return []
      }

      throw error
    }

    const entries = text
      .split("\n")
      .filter(Boolean)
      .map((line) => historyEntrySchema.parse(JSON.parse(line)))
    let previous = "GENESIS"

    for (const [index, entry] of entries.entries()) {
      const { entryDigest: _entryDigest, ...base } = entry

      if (
        entry.sequence !== index + 1 ||
        entry.previousDigest !== previous ||
        canonicalDigest.json("ev.qualification-history-entry.v1", base) !== entry.entryDigest
      ) {
        throw new Error("Host qualification history digest chain is invalid")
      }

      parseHostQualificationReport(entry.report)
      previous = entry.entryDigest
    }

    return entries
  }

  private async atomicLatest(harness: "copilot" | "opencode", entry: HistoryEntry): Promise<void> {
    const directory = this.directory(harness)
    const destination = path.join(directory, "latest.json")
    const temporary = path.join(directory, `.latest.${process.pid}.${Date.now()}.tmp`)
    const handle = await open(temporary, "wx", 0o600)

    try {
      await handle.writeFile(`${JSON.stringify(entry, null, 2)}\n`, "utf8")
      await handle.sync()
    } finally {
      await handle.close()
    }

    await rename(temporary, destination)
    const directoryHandle = await open(directory, "r")

    try {
      await directoryHandle.sync()
    } finally {
      await directoryHandle.close()
    }
  }
}
