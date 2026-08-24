import { z } from "zod"
import {
  bitbucketSnapshotDigest,
  normalizedBitbucketPrSnapshotSchema,
  type NormalizedBitbucketPrSnapshot
} from "../domain/host-artifact.js"
import { extractJiraKeys } from "./jira.js"

const positiveInteger = z.union([z.number().int().positive(), z.string().regex(/^\d+$/u)])
const nonnegativeInteger = z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/u)])
const completenessValue = z.union([z.literal("complete"), z.literal(true)])

const rawSnapshotSchema = z
  .object({
    workspace: z.string(),
    repository: z.string(),
    prId: positiveInteger,
    title: z.string(),
    state: z.string(),
    authorUuid: z.string(),
    baseSha: z.string(),
    baseRef: z.string().optional(),
    headSha: z.string(),
    diff: z.string(),
    diffstat: z.array(
      z
        .object({
          path: z.string(),
          status: z.string(),
          linesAdded: nonnegativeInteger,
          linesRemoved: nonnegativeInteger
        })
        .strict()
    ),
    comments: z.array(
      z
        .object({
          id: positiveInteger,
          actorUuid: z.string(),
          body: z.string()
        })
        .strict()
    ),
    completeness: z
      .object({
        diff: completenessValue,
        diffstat: completenessValue,
        comments: completenessValue
      })
      .strict()
  })
  .strict()

const normalizeUuid = (value: string): string =>
  value
    .trim()
    .replace(/^\{(.+)\}$/u, "$1")
    .toLowerCase()

const normalizeNewlines = (value: string): string => value.replace(/\r\n?/gu, "\n")

const normalizePath = (value: string): string => {
  const normalized = value.normalize("NFC")
  const segments = normalized.split("/")

  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    segments.some((segment) => segment === "." || segment === ".." || !segment)
  ) {
    throw new Error(`Invalid Bitbucket diffstat path: ${value}`)
  }

  return normalized
}

const normalizeStatus = (
  value: string
): "added" | "modified" | "deleted" | "renamed" | "binary" => {
  const normalized = value.trim().toLowerCase()

  if (normalized === "removed") {
    return "deleted"
  }

  if (["added", "modified", "deleted", "renamed", "binary"].includes(normalized)) {
    return normalized as "added" | "modified" | "deleted" | "renamed" | "binary"
  }

  throw new Error(`Unsupported Bitbucket diffstat status: ${value}`)
}

const toNumber = (value: number | string): number => Number(value)

export const normalizeBitbucketPrSnapshot = (input: unknown): NormalizedBitbucketPrSnapshot => {
  const raw = rawSnapshotSchema.parse(input)
  const commentIds = raw.comments.map((comment) => toNumber(comment.id))

  if (new Set(commentIds).size !== commentIds.length) {
    throw new Error("Bitbucket snapshot contains duplicate comment IDs")
  }

  const diffstatPaths = raw.diffstat.map((entry) => normalizePath(entry.path))

  if (new Set(diffstatPaths).size !== diffstatPaths.length) {
    throw new Error("Bitbucket snapshot contains duplicate diffstat paths")
  }

  const snapshot = {
    workspace: raw.workspace.trim().toLowerCase(),
    repository: raw.repository.trim().toLowerCase(),
    prId: toNumber(raw.prId),
    title: raw.title.normalize("NFC"),
    jiraKeys: extractJiraKeys(raw.title.normalize("NFC")),
    state: raw.state.trim().toUpperCase(),
    authorUuid: normalizeUuid(raw.authorUuid),
    baseSha: raw.baseSha.trim().toLowerCase(),
    ...(raw.baseRef ? { baseRef: raw.baseRef.trim() } : {}),
    headSha: raw.headSha.trim().toLowerCase(),
    diff: normalizeNewlines(raw.diff),
    diffstat: raw.diffstat
      .map((entry) => ({
        path: normalizePath(entry.path),
        status: normalizeStatus(entry.status),
        linesAdded: toNumber(entry.linesAdded),
        linesRemoved: toNumber(entry.linesRemoved)
      }))
      .sort((left, right) => left.path.localeCompare(right.path)),
    comments: raw.comments
      .map((comment) => ({
        id: toNumber(comment.id),
        actorUuid: normalizeUuid(comment.actorUuid),
        body: normalizeNewlines(comment.body).normalize("NFC")
      }))
      .sort((left, right) => left.id - right.id),
    completeness: {
      diff: "complete" as const,
      diffstat: "complete" as const,
      comments: "complete" as const
    }
  }

  return normalizedBitbucketPrSnapshotSchema.parse({
    ...snapshot,
    snapshotDigest: bitbucketSnapshotDigest(snapshot)
  })
}
