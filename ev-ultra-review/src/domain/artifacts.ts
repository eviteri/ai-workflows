import { z } from "zod";

export const sourceLocationSchema = z
  .object({
    path: z.string().min(1),
    side: z.enum(["new", "old"]),
    line: z.number().int().positive(),
    revision: z.union([
      z.object({ kind: z.literal("commit"), commitSha: z.string().regex(/^[a-f0-9]{7,64}$/) }),
      z.object({ kind: z.literal("working_tree"), scopeDigest: z.string().length(64) })
    ])
  })
  .strict();

export type SourceLocation = z.infer<typeof sourceLocationSchema>;

export const evidenceSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum([
      "diff",
      "source_context",
      "call_site",
      "test",
      "command",
      "configuration",
      "requirement",
      "repository_instruction",
      "generated_artifact",
      "detector",
      "policy",
      "scanner"
    ]),
    summary: z.string().min(1).max(4000),
    artifactId: z.string().min(1),
    digest: z.string().length(64),
    sourceSequence: z.number().int().positive(),
    schemaVersion: z.number().int().positive(),
    location: sourceLocationSchema.optional()
  })
  .strict();

export type Evidence = z.infer<typeof evidenceSchema>;

export const candidateFindingSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1).max(160),
    location: sourceLocationSchema,
    claim: z.string().min(1).max(4000),
    impact: z.string().min(1).max(4000),
    affectedPath: z.array(z.string().min(1)).min(1),
    proposedSeverity: z.enum(["critical", "major", "minor"]),
    evidenceIds: z.array(z.string()).min(2)
  })
  .strict();

export type CandidateFinding = z.infer<typeof candidateFindingSchema>;

export const verifiedFindingSchema = candidateFindingSchema
  .extend({
    status: z.literal("verified"),
    validationIds: z.array(z.string()).min(1),
    attemptedDisproof: z.string().min(1),
    confidence: z.enum(["high", "medium"]),
    remediationDirection: z.string().min(1),
    blocking: z.boolean().default(false)
  })
  .strict();

export type VerifiedFinding = z.infer<typeof verifiedFindingSchema>;

export interface Artifact<T = unknown> {
  artifactId: string;
  schemaVersion: number;
  kind: string;
  value: T;
  digest: string;
}

export interface CoverageUnit {
  unitId: string;
  unitKind: "hunk" | "binary" | "rename" | "deletion";
  path: string;
  disposition: "inspect" | "exclude" | "unsupported";
  reason: string;
  evidenceIds: string[];
}

export interface DimensionPlanItem {
  planItemId: string;
  coverageUnitId: string;
  policyPackId: string;
  dimensionId: string;
  applicability: "required" | "not_applicable";
  evidenceIds: string[];
}

export interface DimensionResult {
  planItemId: string;
  status: "checked" | "blocked" | "not_applicable";
  evidenceIds: string[];
  candidateIds: string[];
  reason: string;
}
