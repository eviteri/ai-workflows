import { canonicalDigest } from "../../../src/security/canonical-digest.js";
import type {
  HarnessModelRunner,
  ModelAttempt,
  ModelBinding,
  ModelPreflight,
  ModelRole
} from "../../../src/domain/harness.js";

export interface CopilotHostBridge {
  preflight(binding: ModelBinding): Promise<{
    available: boolean;
    actualModelId?: string;
    sessionId?: string;
    hostVersion: string;
    sdkVersion: string;
    protocolVersion: string;
    observableFields: string[];
  }>;
  invoke<T>(request: {
    role: ModelRole;
    binding: ModelBinding;
    inputArtifactIds: string[];
    jsonSchema: object;
  }): Promise<{ output: T; modelId: string; sessionId: string; messageId: string }>;
}

export class CopilotHarness implements HarnessModelRunner {
  constructor(private readonly bridge: CopilotHostBridge) {}

  async preflight(plan: {
    requiredRoles: ModelRole[];
    bindings: Partial<Record<ModelRole, ModelBinding>>;
  }): Promise<ModelPreflight> {
    const errors: string[] = [];
    const attestations = [];

    for (const role of plan.requiredRoles) {
      const binding = plan.bindings[role];

      if (!binding) {
        errors.push(`Missing binding for ${role}`);
        continue;
      }

      const observed = await this.bridge.preflight(binding);

      if (!observed.available || observed.actualModelId !== binding.modelId) {
        errors.push(`Strict model mismatch for ${role}`);
      }

      attestations.push({
        source: "host_runtime" as const,
        agentId: binding.agentId,
        providerId: binding.providerId,
        modelId: observed.actualModelId ?? "unavailable",
        sessionId: observed.sessionId ?? "none",
        hostVersion: observed.hostVersion,
        sdkVersion: observed.sdkVersion,
        protocolVersion: observed.protocolVersion,
        observedAt: new Date().toISOString(),
        observableFields: observed.observableFields,
        unobservableFields: ["response.reasoningEffort"],
        digest: canonicalDigest.json("ev.binding-attestation.v1", observed)
      });
    }

    return {
      status: errors.length ? "blocked" : "passed",
      bindingAttestations: attestations,
      harnessVersion: "0.4.0",
      sdkProtocolVersion: "qualified-at-runtime",
      policyDigest: canonicalDigest.json("ev.copilot-policy.v1", plan),
      errors
    };
  }

  async invoke<T>(request: {
    runId: string;
    stepId: string;
    attempt: number;
    role: ModelRole;
    binding: ModelBinding;
    inputArtifactIds: [string, ...string[]];
    contextSelectionManifestDigest: string;
    jsonSchema: object;
  }): Promise<ModelAttempt<T>> {
    const beforeRaw = await this.bridge.preflight(request.binding);

    if (!beforeRaw.available || beforeRaw.actualModelId !== request.binding.modelId) {
      throw new Error("Copilot binding drift before invocation");
    }

    const response = await this.bridge.invoke<T>(request);

    if (response.modelId !== request.binding.modelId) {
      throw new Error("Copilot response model mismatch");
    }

    const afterRaw = await this.bridge.preflight(request.binding);

    if (afterRaw.actualModelId !== request.binding.modelId) {
      throw new Error("Copilot binding drift after invocation");
    }

    const attest = (raw: typeof beforeRaw) => ({
      source: "session_configuration" as const,
      agentId: request.binding.agentId,
      providerId: request.binding.providerId,
      modelId: raw.actualModelId ?? "unavailable",
      sessionId: raw.sessionId ?? response.sessionId,
      hostVersion: raw.hostVersion,
      sdkVersion: raw.sdkVersion,
      protocolVersion: raw.protocolVersion,
      observedAt: new Date().toISOString(),
      observableFields: raw.observableFields,
      unobservableFields: ["response.reasoningEffort"],
      digest: canonicalDigest.json("ev.binding-attestation.v1", raw)
    });

    return {
      id: response.messageId,
      output: response.output,
      requestedBinding: request.binding,
      requestedBindingDigest: canonicalDigest.json("ev.model-binding.v1", request.binding),
      orderedInputArtifactIds: request.inputArtifactIds,
      contextSelectionManifestDigest: request.contextSelectionManifestDigest,
      before: attest(beforeRaw),
      after: attest(afterRaw),
      actual: {
        agentId: request.binding.agentId,
        providerId: request.binding.providerId,
        modelId: response.modelId,
        sessionId: response.sessionId,
        messageId: response.messageId,
        observationAuthority: "response"
      }
    };
  }
}

export const createHarness = (bridge: CopilotHostBridge): HarnessModelRunner =>
  new CopilotHarness(bridge);
