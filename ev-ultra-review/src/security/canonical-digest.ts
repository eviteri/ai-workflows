import { createHash, timingSafeEqual } from "node:crypto";

export type Canonicalization = "jcs-rfc8785" | "utf8-lf" | "raw-bytes";

export interface DigestRequest {
  canonicalization: Canonicalization;
  domain: string;
  schemaVersion: number;
  projectionId: string;
  value: unknown;
}

const projectionFields = new Map<string, readonly string[]>([
  ["ev.generic.v1", []],
  ["ev.event.v1", []],
  ["ev.scope.v1", []],
  ["ev.title.v1", []],
  ["ev.artifact.v1", []],
  ["ev.finding.v1", []],
  ["ev.policy.v1", []],
  ["ev.publication-intent.v1", []],
  ["ev.jira-issue.v1", []]
]);

const assertIJson = (value: unknown, seen = new Set<object>()): void => {
  if (
    typeof value === "number" &&
    (!Number.isFinite(value) || (!Number.isSafeInteger(value) && !Number.isInteger(value)))
  ) {
    throw new TypeError("Non-I-JSON number");
  }

  if (
    typeof value === "string" &&
    /[\uD800-\uDFFF]/u.test(value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/gu, ""))
  ) {
    throw new TypeError("Lone surrogate");
  }

  if (
    typeof value === "bigint" ||
    typeof value === "undefined" ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    throw new TypeError("Unsupported JSON value");
  }

  if (value && typeof value === "object") {
    if (seen.has(value)) {
      throw new TypeError("Cyclic value");
    }

    seen.add(value);

    for (const item of Array.isArray(value) ? value : Object.values(value)) {
      assertIJson(item, seen);
    }

    seen.delete(value);
  }
};

const canonicalize = (value: unknown): string => {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalize((value as Record<string, unknown>)[key])}`
      )
      .join(",")}}`;
  }

  throw new TypeError("Unsupported canonical JSON value");
};

export class CanonicalDigest {
  registerProjection(id: string, fields: readonly string[]): void {
    if (projectionFields.has(id)) {
      throw new Error(`Projection already registered: ${id}`);
    }

    projectionFields.set(id, fields);
  }

  digest(request: DigestRequest): string {
    if (!projectionFields.has(request.projectionId)) {
      throw new Error(`Unregistered projection: ${request.projectionId}`);
    }

    let value = request.value;

    if (request.canonicalization !== "jcs-rfc8785") {
      const bytes =
        request.canonicalization === "utf8-lf"
          ? Buffer.from(String(request.value).replace(/\r\n?/g, "\n"), "utf8")
          : Buffer.isBuffer(request.value)
            ? request.value
            : Buffer.from(request.value as Uint8Array);

      value = { byteLength: bytes.byteLength, payloadBase64url: bytes.toString("base64url") };
    } else {
      assertIJson(value);
    }

    const envelope = {
      algorithm: "sha256",
      canonicalization: request.canonicalization,
      domain: request.domain,
      schemaVersion: request.schemaVersion,
      projectionId: request.projectionId,
      value
    };

    return createHash("sha256").update(canonicalize(envelope)).digest("hex");
  }

  json(domain: string, value: unknown, projectionId = "ev.generic.v1"): string {
    return this.digest({
      canonicalization: "jcs-rfc8785",
      domain,
      schemaVersion: 1,
      projectionId,
      value
    });
  }

  bytes(domain: string, value: Uint8Array): string {
    return this.digest({
      canonicalization: "raw-bytes",
      domain,
      schemaVersion: 1,
      projectionId: "ev.artifact.v1",
      value
    });
  }
}

export const constantTimeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && timingSafeEqual(left, right);
};

export const canonicalDigest = new CanonicalDigest();
