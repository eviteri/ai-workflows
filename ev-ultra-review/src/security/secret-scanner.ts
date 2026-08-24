import { lstat, readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { canonicalDigest } from "./canonical-digest.js"

export const SECRET_SCANNER_VERSION = "1.1.0"

const allowlistEntrySchema = z
  .object({
    id: z.string().min(1).max(128),
    path: z.string().min(1).max(1024),
    ruleId: z.string().min(1).max(128),
    valueDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    rationale: z.string().min(1).max(512),
    reviewedBy: z.string().min(1).max(256)
  })
  .strict()

export const secretScanPolicySchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("secret_scan_policy"),
    scannerVersion: z.literal(SECRET_SCANNER_VERSION),
    maxFileBytes: z.number().int().positive().max(5_000_000),
    includePaths: z.array(z.string().min(1).max(1024)).min(1),
    excludedDirectoryNames: z.array(z.string().min(1).max(128)),
    excludedFileSuffixes: z.array(z.string().min(1).max(64)),
    allowlist: z.array(allowlistEntrySchema)
  })
  .strict()

export interface SecretFinding {
  path: string
  line: number
  ruleId: string
  valueDigest: string
}

export interface SecretScanReport {
  schemaVersion: 1
  kind: "secret_scan_report"
  scannerVersion: string
  policyDigest: string
  status: "passed" | "failed"
  scannedFiles: number
  scannedBytes: number
  contentDigest: string
  findings: SecretFinding[]
  reportDigest: string
}

interface SecretRule {
  id: string
  pattern: RegExp
  valueGroup: number
}

const rules: SecretRule[] = [
  {
    id: "github_or_gitlab_token",
    pattern: /\b((?:gh[opusr]|glpat)_[A-Za-z0-9_-]{16,})\b/gu,
    valueGroup: 1
  },
  {
    id: "slack_token",
    pattern: /\b(xox[baprs]-[A-Za-z0-9-]{16,})\b/gu,
    valueGroup: 1
  },
  {
    id: "aws_access_key",
    pattern: /\b((?:AKIA|ASIA)[A-Z0-9]{16})\b/gu,
    valueGroup: 1
  },
  {
    id: "private_key",
    pattern: /(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/gu,
    valueGroup: 1
  },
  {
    id: "authorization_header",
    pattern: /authorization\s*:\s*(?:bearer|basic)\s+([^\s"']{12,})/giu,
    valueGroup: 1
  },
  {
    id: "credential_assignment",
    pattern:
      /(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[=:]\s*["']?([^\s"']{12,})/giu,
    valueGroup: 1
  }
]

const safeRelativePath = (value: string): string => {
  const normalized = value.replaceAll("\\", "/")

  if (
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error(`Secret-scan path is unsafe: ${value}`)
  }

  return normalized
}

const collectFiles = async (
  repositoryRoot: string,
  relativePath: string,
  policy: z.infer<typeof secretScanPolicySchema>,
  output: string[]
): Promise<void> => {
  const absolute = path.join(repositoryRoot, relativePath)
  let metadata

  try {
    metadata = await lstat(absolute)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`Secret-scan required path is missing: ${relativePath}`)
    }

    throw error
  }

  if (metadata.isSymbolicLink()) {
    throw new Error(`Secret-scan path must not be a symlink: ${relativePath}`)
  }

  if (metadata.isFile()) {
    if (!policy.excludedFileSuffixes.some((suffix) => relativePath.endsWith(suffix))) {
      output.push(relativePath)
    }

    return
  }

  if (!metadata.isDirectory()) {
    throw new Error(`Secret-scan path is neither a regular file nor directory: ${relativePath}`)
  }

  for (const entry of (await readdir(absolute, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    if (entry.isDirectory() && policy.excludedDirectoryNames.includes(entry.name)) {
      continue
    }

    await collectFiles(repositoryRoot, path.posix.join(relativePath, entry.name), policy, output)
  }
}

const lineAt = (value: string, offset: number): number => value.slice(0, offset).split("\n").length

const shannonEntropy = (value: string): number => {
  const counts = new Map<string, number>()

  for (const character of value) {
    counts.set(character, (counts.get(character) ?? 0) + 1)
  }

  return [...counts.values()].reduce((entropy, count) => {
    const probability = count / value.length

    return entropy - probability * Math.log2(probability)
  }, 0)
}

export const secretScanPolicyDigest = (value: unknown): string =>
  canonicalDigest.json("ev.secret-scan-policy.v1", secretScanPolicySchema.parse(value))

export const scanReleaseSecrets = async (input: {
  repositoryRoot: string
  policy: unknown
  additionalPaths?: string[]
}): Promise<SecretScanReport> => {
  const policy = secretScanPolicySchema.parse(input.policy)
  const files: string[] = []

  for (const includePath of [...policy.includePaths, ...(input.additionalPaths ?? [])]) {
    await collectFiles(input.repositoryRoot, safeRelativePath(includePath), policy, files)
  }

  const uniqueFiles = [...new Set(files)].sort()
  const findings: SecretFinding[] = []
  const contentBindings: Array<{ path: string; digest: string }> = []
  const observedAllowlistIds = new Set<string>()
  let scannedBytes = 0

  for (const relativePath of uniqueFiles) {
    const bytes = await readFile(path.join(input.repositoryRoot, relativePath))

    if (bytes.byteLength > policy.maxFileBytes) {
      throw new Error(`Secret-scan file exceeds the configured size limit: ${relativePath}`)
    }

    if (bytes.includes(0)) {
      throw new Error(`Secret-scan encountered unsupported binary content: ${relativePath}`)
    }

    scannedBytes += bytes.byteLength
    contentBindings.push({
      path: relativePath,
      digest: canonicalDigest.bytes("ev.secret-scan-file.v1", bytes)
    })
    const content = bytes.toString("utf8")

    for (const rule of rules) {
      for (const match of content.matchAll(rule.pattern)) {
        const value = match[rule.valueGroup]

        if (!value || match.index === undefined) {
          continue
        }

        const valueDigest = canonicalDigest.bytes("ev.secret-scan-value.v1", Buffer.from(value))
        const finding = {
          path: relativePath,
          line: lineAt(content, match.index),
          ruleId: rule.id,
          valueDigest
        }
        const allowed = policy.allowlist.some((entry) => {
          const matches =
            entry.path === finding.path &&
            entry.ruleId === finding.ruleId &&
            entry.valueDigest === finding.valueDigest

          if (matches) {
            observedAllowlistIds.add(entry.id)
          }

          return matches
        })

        if (!allowed) {
          findings.push(finding)
        }
      }
    }

    for (const match of content.matchAll(/\b[A-Za-z0-9+/_-]{24,}\b={0,2}/gu)) {
      const value = match[0]
      const offset = match.index
      const context = content.slice(Math.max(0, offset - 80), offset)
      const credentialContext =
        /(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[=:]\s*["']?$/iu.test(
          context
        )
      const characterClasses = [/[a-z]/u, /[A-Z]/u, /[0-9]/u, /[+/_=-]/u].filter((pattern) =>
        pattern.test(value)
      ).length

      if (!credentialContext || characterClasses < 3 || shannonEntropy(value) < 3.8) {
        continue
      }

      const finding = {
        path: relativePath,
        line: lineAt(content, offset),
        ruleId: "high_entropy_credential",
        valueDigest: canonicalDigest.bytes("ev.secret-scan-value.v1", Buffer.from(value))
      }
      const allowed = policy.allowlist.some((entry) => {
        const matches =
          entry.path === finding.path &&
          entry.ruleId === finding.ruleId &&
          entry.valueDigest === finding.valueDigest

        if (matches) {
          observedAllowlistIds.add(entry.id)
        }

        return matches
      })

      if (!allowed) {
        findings.push(finding)
      }
    }
  }

  const staleAllowlist = policy.allowlist.filter((entry) => !observedAllowlistIds.has(entry.id))

  if (staleAllowlist.length) {
    throw new Error(
      `Secret-scan allowlist contains unobserved entries: ${staleAllowlist.map((entry) => entry.id).join(", ")}`
    )
  }

  findings.sort((left, right) =>
    `${left.path}:${left.line}:${left.ruleId}:${left.valueDigest}`.localeCompare(
      `${right.path}:${right.line}:${right.ruleId}:${right.valueDigest}`
    )
  )
  const base = {
    schemaVersion: 1 as const,
    kind: "secret_scan_report" as const,
    scannerVersion: SECRET_SCANNER_VERSION,
    policyDigest: secretScanPolicyDigest(policy),
    status: findings.length ? ("failed" as const) : ("passed" as const),
    scannedFiles: uniqueFiles.length,
    scannedBytes,
    contentDigest: canonicalDigest.json("ev.secret-scan-content.v1", contentBindings),
    findings
  }

  return {
    ...base,
    reportDigest: canonicalDigest.json("ev.secret-scan-report.v1", base)
  }
}
