import {
  createBitbucketPrHostArtifact,
  createJiraIssueHostArtifact,
  jiraIssuePayloadSchema,
  type HostArtifact,
  type HostArtifactProvenance
} from "../domain/host-artifact.js"
import { normalizeBitbucketPrSnapshot } from "../normalization/bitbucket.js"

export type HostCapabilityId = "scm.bitbucket.pr.read" | "tracker.jira.issue.read"

export const prepareHostArtifact = (
  capabilityId: HostCapabilityId,
  rawPayload: unknown,
  provenance: HostArtifactProvenance
): HostArtifact => {
  if (capabilityId === "scm.bitbucket.pr.read") {
    return createBitbucketPrHostArtifact(normalizeBitbucketPrSnapshot(rawPayload), provenance)
  }

  return createJiraIssueHostArtifact(jiraIssuePayloadSchema.parse(rawPayload), provenance)
}
