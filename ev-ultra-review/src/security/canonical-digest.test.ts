import { describe, expect, it } from "vitest"
import { CanonicalDigest, canonicalDigest } from "./canonical-digest.js"
describe("CanonicalDigest", () => {
  it("is stable across object key order and domain separated", () => {
    expect(canonicalDigest.json("ev.test.v1", { b: 2, a: 1 })).toBe(
      canonicalDigest.json("ev.test.v1", { a: 1, b: 2 })
    )
    expect(canonicalDigest.json("ev.test.v1", { a: 1 })).not.toBe(
      canonicalDigest.json("ev.other.v1", { a: 1 })
    )
  })
  it("normalizes LF only for the text contract", () => {
    const service = new CanonicalDigest()

    expect(
      service.digest({
        canonicalization: "utf8-lf",
        domain: "ev.text.v1",
        schemaVersion: 1,
        projectionId: "ev.artifact.v1",
        value: "a\r\nb"
      })
    ).toBe(
      service.digest({
        canonicalization: "utf8-lf",
        domain: "ev.text.v1",
        schemaVersion: 1,
        projectionId: "ev.artifact.v1",
        value: "a\nb"
      })
    )
  })
  it("rejects unknown projections and unsupported JSON", () => {
    expect(() =>
      canonicalDigest.digest({
        canonicalization: "jcs-rfc8785",
        domain: "x",
        schemaVersion: 1,
        projectionId: "unknown",
        value: {}
      })
    ).toThrow(/Unregistered/)
    expect(() => canonicalDigest.json("x", { bad: undefined })).toThrow(/Unsupported/)
  })

  it("canonicalizes finite RFC 8785 fractional numbers", () => {
    expect(canonicalDigest.json("ev.number.v1", { value: 1.25 })).toBe(
      canonicalDigest.json("ev.number.v1", { value: 1.25 })
    )
    expect(canonicalDigest.json("ev.number.v1", { value: -0 })).toBe(
      canonicalDigest.json("ev.number.v1", { value: 0 })
    )
    expect(() => canonicalDigest.json("ev.number.v1", { value: Number.POSITIVE_INFINITY })).toThrow(
      "Non-I-JSON number"
    )
  })
})
