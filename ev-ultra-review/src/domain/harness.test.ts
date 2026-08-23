import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CopilotHarness } from "../../harnesses/copilot/src/copilot-harness.js";
import { OpenCodeHarness } from "../../harnesses/opencode/src/opencode-harness.js";

const binding = {
  agentId: "risk",
  providerId: "openai",
  modelId: "gpt",
  variant: "high",
  profileDigest: "p"
};

describe("HarnessModelRunner contract", () => {
  it("returns equivalent structured output across qualified host implementations", async () => {
    const copilot = new CopilotHarness({
      preflight: async () => ({
        available: true,
        actualModelId: "gpt",
        sessionId: "s",
        hostVersion: "1",
        sdkVersion: "1",
        protocolVersion: "1",
        observableFields: ["modelId"]
      }),
      invoke: async <T>() => ({
        output: { candidates: [] } as T,
        modelId: "gpt",
        sessionId: "s",
        messageId: "m"
      })
    });
    const opencode = new OpenCodeHarness({
      inspect: async () => ({
        available: true,
        providerId: "openai",
        modelId: "gpt",
        variant: "high",
        sessionId: "s",
        hostVersion: "1",
        sdkVersion: "1",
        protocolVersion: "1"
      }),
      invoke: async <T>() => ({
        output: { candidates: [] } as T,
        providerId: "openai",
        modelId: "gpt",
        variant: "high",
        sessionId: "s",
        messageId: "m"
      })
    });
    const request = {
      runId: "r",
      stepId: "analyze",
      attempt: 1,
      role: "risk_analyzer" as const,
      binding,
      inputArtifactIds: ["a"] as [string, ...string[]],
      contextSelectionManifestDigest: "c",
      jsonSchema: {}
    };

    expect((await copilot.invoke(request)).output).toEqual((await opencode.invoke(request)).output);
  });

  it("exposes the same roles through host-specific agent formats", async () => {
    const copilotRoot = path.resolve("harnesses", "copilot", "package", "agents");
    const openCodeRoot = path.resolve("harnesses", "opencode", "package", ".opencode", "agents");
    const [copilotFiles, openCodeFiles] = await Promise.all([
      readdir(copilotRoot),
      readdir(openCodeRoot)
    ]);
    const copilotRoles = copilotFiles.map((file) => file.replace(/\.agent\.md$/, "")).sort();
    const openCodeRoles = openCodeFiles.map((file) => file.replace(/\.md$/, "")).sort();

    expect(copilotRoles).toEqual(openCodeRoles);

    const [copilotAgent, openCodeAgent] = await Promise.all([
      readFile(path.join(copilotRoot, "ev-reviewer.agent.md"), "utf8"),
      readFile(path.join(openCodeRoot, "ev-reviewer.md"), "utf8")
    ]);

    expect(copilotAgent).toContain("disable-model-invocation:");
    expect(copilotAgent).not.toContain("\nmode:");
    expect(openCodeAgent).toContain("\nmode:");
    expect(openCodeAgent).not.toContain("disable-model-invocation:");
  });
});
