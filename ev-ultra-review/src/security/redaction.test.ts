import { describe, expect, it } from "vitest";
import { redact, validateOutput } from "./redaction.js";

describe("redaction", () => {
  it("redacts credential patterns", () => {
    expect(redact("Authorization: Bearer abcdefghijklmnop").changed).toBe(true);
  });

  it("rejects bidirectional control characters", () => {
    expect(validateOutput("safe\u202Eunsafe")).toContain("bidi_control");
  });
});
