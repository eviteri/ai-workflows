import type {
  BitbucketPrHostArtifact,
  HostArtifact,
  JiraIssueHostArtifact
} from "../domain/host-artifact.js"

export interface BitbucketPrCoordinates {
  workspace: string
  repository: string
  prId: number
}

export interface PullRequestHostArtifacts {
  bitbucket: BitbucketPrHostArtifact
  jira: JiraIssueHostArtifact[]
}

export interface LocalJiraHostArtifacts {
  jira: JiraIssueHostArtifact[]
  harness?: "copilot" | "opencode"
}

export const parseBitbucketPrCoordinates = (value: string): BitbucketPrCoordinates => {
  const match = value.match(/^([^/#\s]+)\/([^/#\s]+)#([1-9]\d*)$/u)

  if (!match?.[1] || !match[2] || !match[3]) {
    throw new Error("Bitbucket PR must use workspace/repository#id")
  }

  return {
    workspace: match[1].normalize("NFC").toLowerCase(),
    repository: match[2].normalize("NFC").toLowerCase(),
    prId: Number(match[3])
  }
}

export const validatePullRequestHostArtifacts = (
  coordinates: BitbucketPrCoordinates,
  artifacts: HostArtifact[]
): PullRequestHostArtifacts => {
  const bitbucket = artifacts.filter(
    (artifact): artifact is BitbucketPrHostArtifact =>
      artifact.capabilityId === "scm.bitbucket.pr.read"
  )
  const jira = artifacts.filter(
    (artifact): artifact is JiraIssueHostArtifact =>
      artifact.capabilityId === "tracker.jira.issue.read"
  )

  if (bitbucket.length !== 1) {
    throw new Error("Exactly one Bitbucket PR host artifact is required")
  }

  const pr = bitbucket[0] as BitbucketPrHostArtifact

  if (
    pr.payload.workspace !== coordinates.workspace ||
    pr.payload.repository !== coordinates.repository ||
    pr.payload.prId !== coordinates.prId
  ) {
    throw new Error("Bitbucket host artifact does not match requested PR coordinates")
  }

  if (pr.payload.state !== "OPEN") {
    throw new Error(`Bitbucket PR must be open, received ${pr.payload.state}`)
  }

  const harness = pr.provenance.harness

  if (jira.some((artifact) => artifact.provenance.harness !== harness)) {
    throw new Error("All host artifacts must originate from the active harness")
  }

  const requiredKeys = pr.payload.jiraKeys
  const suppliedKeys = jira.map((artifact) => artifact.payload.key)

  if (new Set(suppliedKeys).size !== suppliedKeys.length) {
    throw new Error("Duplicate Jira host artifact")
  }

  const missing = requiredKeys.filter((key) => !suppliedKeys.includes(key))
  const unexpected = suppliedKeys.filter((key) => !requiredKeys.includes(key))

  if (missing.length || unexpected.length) {
    throw new Error(
      `Jira host artifacts do not match title-derived keys; missing=${missing.join(",") || "none"}; unexpected=${unexpected.join(",") || "none"}`
    )
  }

  return {
    bitbucket: pr,
    jira: [...jira].sort(
      (left, right) =>
        requiredKeys.indexOf(left.payload.key) - requiredKeys.indexOf(right.payload.key)
    )
  }
}

export const validateLocalJiraHostArtifacts = (
  requestedKeys: string[],
  artifacts: HostArtifact[]
): LocalJiraHostArtifacts => {
  const normalizedKeys = requestedKeys.map((key) => key.normalize("NFC").toUpperCase())

  if (
    new Set(normalizedKeys).size !== normalizedKeys.length ||
    normalizedKeys.some((key) => !/^[A-Z][A-Z0-9]+-\d+$/u.test(key))
  ) {
    throw new Error("Explicit Jira keys must be unique and use PROJECT-123 form")
  }

  const unexpected = artifacts.filter(
    (artifact) => artifact.capabilityId !== "tracker.jira.issue.read"
  )

  if (unexpected.length) {
    throw new Error("Local Jira review accepts only Jira issue host artifacts")
  }

  const jira = artifacts as JiraIssueHostArtifact[]
  const suppliedKeys = jira.map((artifact) => artifact.payload.key)

  if (new Set(suppliedKeys).size !== suppliedKeys.length) {
    throw new Error("Duplicate Jira host artifact")
  }

  const missing = normalizedKeys.filter((key) => !suppliedKeys.includes(key))
  const extra = suppliedKeys.filter((key) => !normalizedKeys.includes(key))

  if (missing.length || extra.length) {
    throw new Error(
      `Jira host artifacts do not match explicit keys; missing=${missing.join(",") || "none"}; unexpected=${extra.join(",") || "none"}`
    )
  }

  const harnesses = new Set(jira.map((artifact) => artifact.provenance.harness))

  if (harnesses.size > 1) {
    throw new Error("All local Jira host artifacts must originate from the active harness")
  }

  const harness = jira[0]?.provenance.harness

  return {
    jira: [...jira].sort(
      (left, right) =>
        normalizedKeys.indexOf(left.payload.key) - normalizedKeys.indexOf(right.payload.key)
    ),
    ...(harness ? { harness } : {})
  }
}
