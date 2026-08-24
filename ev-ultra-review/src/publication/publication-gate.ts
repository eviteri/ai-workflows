import { createHmac, randomBytes } from "node:crypto"
import { canonicalDigest } from "../security/canonical-digest.js"
import type { ReviewResult } from "../review/renderer.js"
import { renderFindingComment, serializeComment } from "./conventional-comments.js"
import { validateOutput } from "../security/redaction.js"

export interface PublicationIdentity {
  expectedActorUuid: string
  markerKeyId: string
  bitbucketCredentialHandleId: string
  markerKeyHandleId: string
  trustSource: "interactive_credential_broker" | "automation_policy_broker"
  provenanceArtifactId: string
  trustPolicyDigest?: string
  trustArtifactId?: string
  approvalAuthorityId?: string
  identityDigest: string
}

export interface PublicationAction {
  kind: "inline_create" | "top_level_clean_create" | "reply_create"
  findingId?: string
  path?: string
  line?: number
  body: string
  publicationKey: string
  payloadDigest: string
}

export interface PublicationIntent {
  destination: { workspace: string; repository: string; pullRequestId: number }
  headSha: string
  titleDigest: string
  reviewRevision: number
  actions: PublicationAction[]
  evidenceDigests: string[]
  intentDigest: string
}

export interface InteractiveApproval {
  authority: "human"
  destinationDigest: string
  headSha: string
  titleDigest: string
  reviewRevision: number
  intentDigest: string
  payloadDigests: [string, ...string[]]
  publicationIdentityDigest: string
  nonce: string
  expiresAt: string
  userProvenanceArtifactId: string
  approvalDigest: string
}

export interface TrustedAutomationPolicy {
  schemaVersion: 1
  allowedDestinations: Array<{ workspace: string; repository: string }>
  allowedActions: string[]
  publicationLeaseProviderId: string
  expectedActorUuid: string
  markerKeyId: string
  protectedBaseRefs: string[]
  expiresAt?: string
  policyDigest: string
  trustArtifactId: string
  source: "explicit_cli_path" | "trusted_base_revision"
}

const authorizedPublicationBrand: unique symbol = Symbol("AuthorizedPublication")

export interface AuthorizedPublication {
  readonly [authorizedPublicationBrand]: true
  authorizationArtifactId: string
  publicationIdentityDigest: string
  intentDigest: string
  replayTokenDigest: string
}

export const prepareIntent = (
  result: ReviewResult,
  destination: PublicationIntent["destination"],
  titleDigest: string,
  identity: PublicationIdentity,
  reviewRevision = 1
): PublicationIntent => {
  if (result.limitations.some((item) => /blocked|unsupported|partial|stale/i.test(item))) {
    throw new Error("Partial or blocked review cannot be published")
  }

  const actions: PublicationAction[] = result.findings.length
    ? result.findings.map((finding) => {
        const body = serializeComment(renderFindingComment(finding))
        const placement = { path: finding.location.path, line: finding.location.line }
        const publicationKey = canonicalDigest.json("ev.publication-key.v1", {
          destination,
          headSha: result.headSha,
          kind: "inline_create",
          placement,
          fingerprint: finding.id
        })

        return {
          kind: "inline_create",
          findingId: finding.id,
          ...placement,
          body,
          publicationKey,
          payloadDigest: canonicalDigest.json("ev.publication-payload.v1", body)
        }
      })
    : [
        {
          kind: "top_level_clean_create",
          body: "Looks good to me — no problems found.",
          publicationKey: canonicalDigest.json("ev.publication-key.v1", {
            destination,
            headSha: result.headSha,
            kind: "top_level_clean_create"
          }),
          payloadDigest: canonicalDigest.json(
            "ev.publication-payload.v1",
            "Looks good to me — no problems found."
          )
        }
      ]
  const sortedActions = actions.sort(
    (left, right) =>
      (left.path ?? "").localeCompare(right.path ?? "", "en") ||
      (left.line ?? 0) - (right.line ?? 0) ||
      left.publicationKey.localeCompare(right.publicationKey, "en") ||
      left.payloadDigest.localeCompare(right.payloadDigest, "en")
  )

  if (sortedActions.some((action) => validateOutput(action.body).length)) {
    throw new Error("Publication intent contains unsafe output")
  }

  const base = {
    destination,
    headSha: result.headSha,
    titleDigest,
    reviewRevision,
    actions: sortedActions,
    evidenceDigests: result.findings.flatMap((item) => item.evidenceIds),
    publicationIdentityDigest: identity.identityDigest
  }

  return {
    ...base,
    intentDigest: canonicalDigest.json("ev.publication-intent.v1", base, "ev.publication-intent.v1")
  }
}

export class PublicationGate {
  private readonly consumedNonces = new Set<string>()

  approve(
    intent: PublicationIntent,
    identity: PublicationIdentity,
    authority: InteractiveApproval | TrustedAutomationPolicy
  ): AuthorizedPublication {
    const { identityDigest, ...identityProjection } = identity

    if (identityDigest !== canonicalDigest.json("ev.publication-identity.v1", identityProjection)) {
      throw new Error("Publication identity digest mismatch")
    }

    let authorizationArtifactId: string

    if ("authority" in authority) {
      const { approvalDigest, ...approvalBase } = authority
      const expectedDestinationDigest = canonicalDigest.json(
        "ev.publication-destination.v1",
        intent.destination
      )

      if (
        approvalDigest !== canonicalDigest.json("ev.interactive-approval.v1", approvalBase) ||
        authority.destinationDigest !== expectedDestinationDigest ||
        authority.headSha !== intent.headSha ||
        authority.titleDigest !== intent.titleDigest ||
        authority.reviewRevision !== intent.reviewRevision ||
        authority.intentDigest !== intent.intentDigest ||
        JSON.stringify(authority.payloadDigests) !==
          JSON.stringify(intent.actions.map((action) => action.payloadDigest)) ||
        authority.publicationIdentityDigest !== identity.identityDigest ||
        (identity.approvalAuthorityId !== undefined &&
          authority.userProvenanceArtifactId !== identity.approvalAuthorityId) ||
        new Date(authority.expiresAt) <= new Date() ||
        this.consumedNonces.has(authority.nonce)
      ) {
        throw new Error("Interactive approval mismatch, expiry, or replay")
      }

      this.consumedNonces.add(authority.nonce)
      authorizationArtifactId = authority.approvalDigest
    } else {
      if (authority.expiresAt && new Date(authority.expiresAt) <= new Date()) {
        throw new Error("Automation policy expired")
      }

      if (
        !authority.allowedDestinations.some(
          (item) =>
            item.workspace === intent.destination.workspace &&
            item.repository === intent.destination.repository
        ) ||
        authority.expectedActorUuid !== identity.expectedActorUuid ||
        authority.markerKeyId !== identity.markerKeyId
      ) {
        throw new Error("Automation policy does not authorize destination or identity")
      }

      authorizationArtifactId = authority.trustArtifactId
    }

    return {
      [authorizedPublicationBrand]: true,
      authorizationArtifactId,
      publicationIdentityDigest: identity.identityDigest,
      intentDigest: intent.intentDigest,
      replayTokenDigest: canonicalDigest.json("ev.publication-replay-token.v1", {
        intent: intent.intentDigest,
        identity: identity.identityDigest,
        authorizationArtifactId
      })
    }
  }
}

export const createInteractiveApproval = (
  intent: PublicationIntent,
  identity: PublicationIdentity,
  ttlMs = 300_000,
  userProvenanceArtifactId = "interactive-local-user"
): InteractiveApproval => {
  const base = {
    authority: "human" as const,
    destinationDigest: canonicalDigest.json("ev.publication-destination.v1", intent.destination),
    headSha: intent.headSha,
    titleDigest: intent.titleDigest,
    reviewRevision: intent.reviewRevision,
    intentDigest: intent.intentDigest,
    payloadDigests: intent.actions.map((action) => action.payloadDigest) as [string, ...string[]],
    publicationIdentityDigest: identity.identityDigest,
    nonce: randomBytes(24).toString("base64url"),
    expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    userProvenanceArtifactId
  }

  return { ...base, approvalDigest: canonicalDigest.json("ev.interactive-approval.v1", base) }
}

export const signMarker = (
  intent: PublicationIntent,
  action: PublicationAction,
  identity: PublicationIdentity,
  key: Uint8Array
): string => {
  const tuple = canonicalDigest.json("ev.publication-marker-tuple.v1", {
    destination: intent.destination,
    headSha: intent.headSha,
    reviewRevision: intent.reviewRevision,
    publicationKey: action.publicationKey,
    payloadDigest: action.payloadDigest,
    expectedActorUuid: identity.expectedActorUuid,
    markerKeyId: identity.markerKeyId
  })

  return createHmac("sha256", key).update(tuple).digest("base64url")
}
