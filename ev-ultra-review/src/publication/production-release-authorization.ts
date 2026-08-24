import { realpath } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { canonicalDigest } from "../security/canonical-digest.js"
import { readOwnerOnlyJsonFile } from "../sources/host-artifact-file.js"

const destinationSchema = z
  .object({
    workspace: z.string().min(1).max(128),
    repository: z.string().min(1).max(128)
  })
  .strict()

export const productionReleaseAuthorizationInputSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("production_release_authorization"),
    authorizationId: z.string().min(1).max(256),
    operatorId: z.string().min(1).max(256),
    automationPolicyDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    qualificationDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    harness: z.enum(["copilot", "opencode"]),
    allowedDestinations: z.array(destinationSchema).min(1),
    issuedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime()
  })
  .strict()

export const trustedProductionReleaseAuthorizationSchema = productionReleaseAuthorizationInputSchema
  .extend({
    source: z.literal("explicit_cli_path"),
    canonicalPathDigest: z.string().length(64),
    authorizationDigest: z.string().length(64)
  })
  .strict()

export type TrustedProductionReleaseAuthorization = z.infer<
  typeof trustedProductionReleaseAuthorizationSchema
>

export const productionReleaseAuthorizationDigest = (
  value: z.input<typeof productionReleaseAuthorizationInputSchema>
): string =>
  canonicalDigest.json(
    "ev.production-release-authorization-input.v1",
    productionReleaseAuthorizationInputSchema.parse(value)
  )

export const parseTrustedProductionReleaseAuthorization = (
  value: unknown,
  now = new Date()
): TrustedProductionReleaseAuthorization => {
  const authorization = trustedProductionReleaseAuthorizationSchema.parse(value)
  const {
    source: _source,
    canonicalPathDigest: _canonicalPathDigest,
    authorizationDigest,
    ...input
  } = authorization

  if (productionReleaseAuthorizationDigest(input) !== authorizationDigest) {
    throw new Error("Production release authorization digest is not self-consistent")
  }

  if (
    new Date(authorization.issuedAt) > now ||
    new Date(authorization.expiresAt) <= now ||
    new Date(authorization.expiresAt) <= new Date(authorization.issuedAt)
  ) {
    throw new Error("Production release authorization is not currently valid")
  }

  return authorization
}

export const loadProductionReleaseAuthorization = async (input: {
  file: string
  repositoryRoot: string
  pinnedDigest: string
}): Promise<TrustedProductionReleaseAuthorization> => {
  const repositoryRoot = await realpath(input.repositoryRoot)
  const authorizationPath = await realpath(path.resolve(input.file))
  const relative = path.relative(repositoryRoot, authorizationPath)

  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    throw new Error("Production release authorization must resolve outside the reviewed worktree")
  }

  const authorizationInput = productionReleaseAuthorizationInputSchema.parse(
    await readOwnerOnlyJsonFile(authorizationPath)
  )
  const authorizationDigest = productionReleaseAuthorizationDigest(authorizationInput)

  if (!/^[a-f0-9]{64}$/u.test(input.pinnedDigest) || input.pinnedDigest !== authorizationDigest) {
    throw new Error("Production release authorization does not match the separate pin")
  }

  return parseTrustedProductionReleaseAuthorization({
    ...authorizationInput,
    source: "explicit_cli_path",
    canonicalPathDigest: canonicalDigest.json(
      "ev.production-release-authorization-path.v1",
      authorizationPath
    ),
    authorizationDigest
  })
}

export const assertProductionReleaseBinding = (
  policy: {
    policyDigest: string
    qualification: {
      harness: "copilot" | "opencode"
      qualificationDigest: string
    }
    allowedDestinations: Array<{
      workspace: string
      repository: string
      environment: "non_production" | "production"
    }>
  },
  authorization: TrustedProductionReleaseAuthorization
): void => {
  const productionDestinations = policy.allowedDestinations.filter(
    (destination) => destination.environment === "production"
  )

  if (
    authorization.automationPolicyDigest !== policy.policyDigest ||
    authorization.qualificationDigest !== policy.qualification.qualificationDigest ||
    authorization.harness !== policy.qualification.harness ||
    productionDestinations.length === 0 ||
    authorization.allowedDestinations.some(
      (authorized) =>
        !productionDestinations.some(
          (destination) =>
            destination.workspace === authorized.workspace &&
            destination.repository === authorized.repository
        )
    )
  ) {
    throw new Error("Production release authorization is not bound to this automation authority")
  }
}
