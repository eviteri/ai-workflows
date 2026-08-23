import { describe, expect, it } from "vitest";
import { handleHook } from "./hook-handler.js";

describe("Copilot harness hook handler", () => {
  it("denies tools outside the application-owned allowlist", () => {
    expect(handleHook({ hookEventName: "preToolUse", toolName: "bash" }).permissionDecision).toBe(
      "deny"
    );
  });

  it("denies publication authority fields on model-callable tools", () => {
    expect(
      handleHook({
        hookEventName: "preToolUse",
        toolName: "ev_review_start",
        toolArgs: { publishMode: "automated" }
      }).permissionDecision
    ).toBe("deny");
  });
});
