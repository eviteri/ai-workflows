import { describe, expect, it } from "vitest";
import { STAGES } from "./workflow.js";
import { BASELINE_DIMENSIONS } from "../review/policies/index.js";
describe("workflow contract", () => {
  it("pins the mandatory workflow and baseline coverage vocabulary", () => {
    expect(STAGES).toHaveLength(8);
    expect(BASELINE_DIMENSIONS).toHaveLength(8);
    expect(new Set(STAGES).size).toBe(STAGES.length);
  });
});
