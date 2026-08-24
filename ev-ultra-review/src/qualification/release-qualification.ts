import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import type { SecretScanReport } from "../security/secret-scanner.js"
import type { DeterministicEvalSummary } from "../evals/deterministic-evals.js"
import type { QualificationHistoryStatus } from "./qualification-history.js"
import type { TrustedAutomationPolicy } from "../publication/automation-policy.js"

export const deterministicQualificationManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("deterministic_qualification_manifest"),
    evalRunId: z.uuid(),
    deterministicScenarioDigest: z.string().length(64),
    summaryDigest: z.string().length(64),
    scenarioResultsDigest: z.string().length(64),
    stepIntegrityDigest: z.string().length(64),
    secretScanReportDigest: z.string().length(64),
    secretScanContentDigest: z.string().length(64),
    liveQualification: z.literal("not_run"),
    releaseThresholdStatus: z.literal("preliminary"),
    manifestDigest: z.string().length(64)
  })
  .strict()

export const releaseQualificationManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("release_qualification_manifest"),
    status: z.enum(["contract_ready", "non_production_ready"]),
    ownerId: z.string().min(1).max(256),
    harness: z.enum(["copilot", "opencode"]),
    requiredQualificationLevel: z.enum(["contract_ready", "non_production_live_qualified"]),
    qualificationDigest: z.string().length(64),
    deterministicManifestDigest: z.string().length(64),
    releaseSecretScanReportDigest: z.string().length(64),
    releaseContentDigest: z.string().length(64),
    packageManifestDigest: z.string().length(64),
    automationPolicyDigest: z.string().length(64).optional(),
    productionReleaseAuthorizationDigest: z.string().length(64).optional(),
    generatedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    liveModelQualification: z.literal("not_run"),
    productionAuthorized: z.literal(false),
    manifestDigest: z.string().length(64)
  })
  .strict()

export type DeterministicQualificationManifest = z.infer<
  typeof deterministicQualificationManifestSchema
>

export type ReleaseQualificationManifest = z.infer<typeof releaseQualificationManifestSchema>

const digestText = (domain: string, value: string): string =>
  canonicalDigest.bytes(domain, Buffer.from(value))

export const createDeterministicQualificationManifest = (input: {
  summary: DeterministicEvalSummary
  deterministicScenarioDigest: string
  scenarioResults: string
  stepIntegrity: string
  secretScan: SecretScanReport
}): DeterministicQualificationManifest => {
  const base = {
    schemaVersion: 1 as const,
    kind: "deterministic_qualification_manifest" as const,
    evalRunId: input.summary.evalRunId,
    deterministicScenarioDigest: input.deterministicScenarioDigest,
    summaryDigest: canonicalDigest.json("ev.eval-summary.v1", input.summary),
    scenarioResultsDigest: digestText("ev.eval-scenario-results.v1", input.scenarioResults),
    stepIntegrityDigest: digestText("ev.eval-step-integrity.v1", input.stepIntegrity),
    secretScanReportDigest: input.secretScan.reportDigest,
    secretScanContentDigest: input.secretScan.contentDigest,
    liveQualification: "not_run" as const,
    releaseThresholdStatus: "preliminary" as const
  }

  return deterministicQualificationManifestSchema.parse({
    ...base,
    manifestDigest: canonicalDigest.json("ev.deterministic-qualification-manifest.v1", base)
  })
}

export const createReleaseQualificationManifest = (input: {
  ownerId: string
  requiredLevel: "contract_ready" | "non_production_live_qualified"
  qualification: QualificationHistoryStatus
  deterministicManifest: DeterministicQualificationManifest
  releaseSecretScan: SecretScanReport
  packageManifest: unknown
  automationPolicy?: TrustedAutomationPolicy
  now?: Date
}): ReleaseQualificationManifest => {
  if (!input.qualification.report || input.releaseSecretScan.status !== "passed") {
    throw new Error("Release qualification requires current evidence and a clean secret scan")
  }

  if (
    input.automationPolicy?.allowedDestinations.some((item) => item.environment === "production")
  ) {
    throw new Error("Production release cannot pass while live model qualification is not run")
  }

  const generatedAt = (input.now ?? new Date()).toISOString()
  const base = {
    schemaVersion: 1 as const,
    kind: "release_qualification_manifest" as const,
    status:
      input.requiredLevel === "non_production_live_qualified"
        ? ("non_production_ready" as const)
        : ("contract_ready" as const),
    ownerId: input.ownerId,
    harness: input.qualification.harness,
    requiredQualificationLevel: input.requiredLevel,
    qualificationDigest: input.qualification.report.qualificationDigest,
    deterministicManifestDigest: input.deterministicManifest.manifestDigest,
    releaseSecretScanReportDigest: input.releaseSecretScan.reportDigest,
    releaseContentDigest: input.releaseSecretScan.contentDigest,
    packageManifestDigest: canonicalDigest.json(
      "ev.release-package-manifest.v1",
      input.packageManifest
    ),
    ...(input.automationPolicy
      ? {
          automationPolicyDigest: input.automationPolicy.policyDigest,
          ...(input.automationPolicy.productionReleaseAuthorization
            ? {
                productionReleaseAuthorizationDigest:
                  input.automationPolicy.productionReleaseAuthorization.authorizationDigest
              }
            : {})
        }
      : {}),
    generatedAt,
    expiresAt: input.qualification.report.requalifyAfter,
    liveModelQualification: "not_run" as const,
    productionAuthorized: false as const
  }

  return releaseQualificationManifestSchema.parse({
    ...base,
    manifestDigest: canonicalDigest.json("ev.release-qualification-manifest.v1", base)
  })
}

export const writeReleaseQualificationManifest = async (
  repositoryRoot: string,
  manifest: ReleaseQualificationManifest,
  output?: string
): Promise<string> => {
  const destination = path.resolve(
    repositoryRoot,
    output ?? path.join(".ev-ultra-review", "release", `${manifest.harness}.json`)
  )
  const relative = path.relative(repositoryRoot, destination)

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Release qualification output must remain inside the repository root")
  }

  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
  const temporary = `${destination}.${process.pid}.tmp`

  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, destination)

  return destination
}

export const readDeterministicQualificationManifest = async (
  file: string
): Promise<DeterministicQualificationManifest> => {
  const manifest = deterministicQualificationManifestSchema.parse(
    JSON.parse(await readFile(file, "utf8"))
  )
  const { manifestDigest, ...base } = manifest

  if (canonicalDigest.json("ev.deterministic-qualification-manifest.v1", base) !== manifestDigest) {
    throw new Error("Deterministic qualification manifest digest mismatch")
  }

  return manifest
}
