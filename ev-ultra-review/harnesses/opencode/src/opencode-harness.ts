import { canonicalDigest } from "../../../src/security/canonical-digest.js";
import type {
  HarnessModelRunner,
  ModelAttempt,
  ModelBinding,
  ModelPreflight,
  ModelRole
} from "../../../src/domain/harness.js";

export interface OpenCodeHostBridge {
  inspect(binding: ModelBinding): Promise<{
    available: boolean;
    providerId: string;
    modelId: string;
    variant?: string;
    sessionId: string;
    hostVersion: string;
    sdkVersion: string;
    protocolVersion: string;
  }>;
  invoke<T>(request: {
    role: ModelRole;
    binding: ModelBinding;
    inputArtifactIds: string[];
    jsonSchema: object;
  }): Promise<{
    output: T;
    providerId: string;
    modelId: string;
    variant?: string;
    sessionId: string;
    messageId: string;
  }>;
}

export class OpenCodeHarness implements HarnessModelRunner {
  constructor(private readonly bridge: OpenCodeHostBridge) {}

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

      const observed = await this.bridge.inspect(binding);

      if (
        !observed.available ||
        observed.providerId !== binding.providerId ||
        observed.modelId !== binding.modelId ||
        observed.variant !== binding.variant
      ) {
        errors.push(`Explicit provider/model/variant mismatch for ${role}`);
      }

      attestations.push({
        source: "host_runtime" as const,
        agentId: binding.agentId,
        providerId: observed.providerId,
        modelId: observed.modelId,
        sessionId: observed.sessionId,
        hostVersion: observed.hostVersion,
        sdkVersion: observed.sdkVersion,
        protocolVersion: observed.protocolVersion,
        observedAt: new Date().toISOString(),
        observableFields: ["providerId", "modelId", "variant"],
        unobservableFields: ["response.reasoningEffort"],
        digest: canonicalDigest.json("ev.binding-attestation.v1", observed)
      });
    }

    return {
      status: errors.length ? "blocked" : "passed",
      bindingAttestations: attestations,
      harnessVersion: "0.4.0",
      sdkProtocolVersion: "qualified-at-runtime",
      policyDigest: canonicalDigest.json("ev.opencode-policy.v1", plan),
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
    const beforeRaw = await this.bridge.inspect(request.binding);
    const response = await this.bridge.invoke<T>(request);
    const afterRaw = await this.bridge.inspect(request.binding);

    for (const item of [beforeRaw, response, afterRaw]) {
      if (
        item.providerId !== request.binding.providerId ||
        item.modelId !== request.binding.modelId ||
        item.variant !== request.binding.variant
      ) {
        throw new Error("OpenCode binding drift");
      }
    }

    const attest = (raw: typeof beforeRaw) => ({
      source: "session_configuration" as const,
      agentId: request.binding.agentId,
      providerId: raw.providerId,
      modelId: raw.modelId,
      sessionId: raw.sessionId,
      hostVersion: raw.hostVersion,
      sdkVersion: raw.sdkVersion,
      protocolVersion: raw.protocolVersion,
      observedAt: new Date().toISOString(),
      observableFields: ["providerId", "modelId", "variant"],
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
        providerId: response.providerId,
        modelId: response.modelId,
        sessionId: response.sessionId,
        messageId: response.messageId,
        observationAuthority: "response"
      }
    };
  }
}

export const createHarness = (bridge: OpenCodeHostBridge): HarnessModelRunner =>
  new OpenCodeHarness(bridge);
