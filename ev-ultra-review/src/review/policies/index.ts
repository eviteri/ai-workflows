import { canonicalDigest } from "../../security/canonical-digest.js"
import type { CoverageUnit, DimensionPlanItem } from "../../domain/artifacts.js"
import type { RepositoryProfile } from "../../context/repository-profiler.js"

export const BASELINE_DIMENSIONS = [
  "correctness_resilience",
  "security_privacy",
  "readability_maintainability",
  "responsibility_coupling",
  "duplication",
  "tests_contracts",
  "dependencies_supply_chain",
  "performance_resources"
] as const
const specialized: Record<string, readonly string[]> = {
  frontend: [
    "semantic_accessibility",
    "keyboard_focus",
    "responsive_states",
    "client_security",
    "render_bundle"
  ],
  java: [
    "runtime_level",
    "nullability_exceptions",
    "resource_closure",
    "concurrency",
    "serialization_logging"
  ],
  api: [
    "authentication_authorization",
    "schema_errors",
    "idempotency_compatibility",
    "pagination_rate_limits",
    "sensitive_observability"
  ],
  mobile: [
    "lifecycle_state",
    "main_thread_concurrency",
    "offline_resources",
    "permissions_privacy",
    "platform_accessibility"
  ],
  data: [
    "transactions_consistency",
    "migration_compatibility",
    "query_scaling",
    "retention_rollback"
  ],
  dependencies: ["manifest_lock_consistency", "version_provenance", "transitive_unused"]
}

export interface ReviewPolicyPackManifest {
  policyPackId: string
  version: string
  dimensions: readonly string[]
  applicabilityPredicateId: string
  primarySourceUrl?: string
  qualifiedAt: string
  definitionDigest: string
}

const policySources: Record<string, string | undefined> = {
  baseline: undefined,
  frontend: "https://www.w3.org/TR/WCAG22/",
  java: "https://docs.oracle.com/javase/specs/",
  api: "https://owasp.org/www-project-api-security/",
  mobile: "https://developer.android.com/topic/architecture/recommendations",
  data: undefined,
  dependencies: undefined
}

const manifestFor = (policyPackId: string): ReviewPolicyPackManifest => {
  const dimensions = policyPackId === "baseline" ? BASELINE_DIMENSIONS : specialized[policyPackId]

  if (!dimensions) {
    throw new Error(`Unknown review policy pack: ${policyPackId}`)
  }

  const base = {
    policyPackId,
    version: "1.0.0",
    dimensions,
    applicabilityPredicateId: `ev.policy-applicability.${policyPackId}.v1`,
    ...(policySources[policyPackId] ? { primarySourceUrl: policySources[policyPackId] } : {}),
    qualifiedAt: "2026-08-23"
  }

  return {
    ...base,
    definitionDigest: canonicalDigest.json("ev.review-policy-pack.v1", base)
  }
}

export const POLICY_PACK_MANIFESTS = Object.freeze(
  Object.fromEntries(
    ["baseline", ...Object.keys(specialized)].map((policyPackId) => [
      policyPackId,
      manifestFor(policyPackId)
    ])
  ) as Record<string, ReviewPolicyPackManifest>
)

const packsFor = (unit: CoverageUnit, profile: RepositoryProfile): string[] => {
  const result = ["baseline"]
  const path = unit.path.toLowerCase()
  const values = profile.detections.map((item) => item.value)

  if (
    /\.(tsx|jsx|vue|svelte|html|css)$/.test(path) ||
    /(^|\/)(frontend|client|ui|components?|pages?|views?)(\/|$)/.test(path)
  ) {
    result.push("frontend")
  }

  if (path.endsWith(".java") || values.includes("java")) {
    result.push("java")
  }

  if (/(controller|route|api|openapi|graphql)/.test(path)) {
    result.push("api")
  }

  if (/(^|\/)(android|ios|mobile)(\/|$)/.test(path)) {
    result.push("mobile")
  }

  if (/\.(sql)$/.test(path) || /(migration|repository|dao|database)/.test(path)) {
    result.push("data")
  }

  if (/(package(-lock)?\.json|pom\.xml|build\.gradle|go\.mod|requirements|pyproject)/.test(path)) {
    result.push("dependencies")
  }

  return [...new Set(result)]
}

export const resolveDimensionPlan = (
  units: CoverageUnit[],
  profile: RepositoryProfile
): {
  items: DimensionPlanItem[]
  manifests: ReviewPolicyPackManifest[]
  planDigest: string
} => {
  const items = units.flatMap((unit) =>
    packsFor(unit, profile).flatMap((pack) =>
      (pack === "baseline" ? BASELINE_DIMENSIONS : (specialized[pack] ?? [])).map((dimension) => ({
        planItemId: canonicalDigest.json("ev.dimension-plan-item.v1", {
          unitId: unit.unitId,
          pack,
          dimension
        }),
        coverageUnitId: unit.unitId,
        policyPackId: pack,
        dimensionId: dimension,
        applicability:
          unit.disposition === "inspect" ? ("required" as const) : ("not_applicable" as const),
        evidenceIds: unit.evidenceIds
      }))
    )
  )

  const manifests = [...new Set(items.map((item) => item.policyPackId))]
    .sort()
    .map((policyPackId) => {
      const manifest = POLICY_PACK_MANIFESTS[policyPackId]

      if (!manifest) {
        throw new Error(`Policy manifest missing for ${policyPackId}`)
      }

      return manifest
    })

  return {
    items,
    manifests,
    planDigest: canonicalDigest.json("ev.dimension-plan.v1", { items, manifests })
  }
}
