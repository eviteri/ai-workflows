export type ModelRole = "coordinator" | "intent_reader" | "risk_analyzer" | "finding_verifier";

export interface ModelBinding {
  agentId: string;
  providerId: string;
  modelId: string;
  variant?: string;
  reasoningEffort?: string;
  profileDigest: string;
}

export interface BindingAttestation {
  source: "host_runtime" | "session_configuration" | "response_metadata";
  agentId: string;
  providerId: string;
  modelId: string;
  sessionId: string;
  hostVersion: string;
  sdkVersion: string;
  protocolVersion: string;
  observedAt: string;
  observableFields: string[];
  unobservableFields: string[];
  digest: string;
}

export interface ModelPreflight {
  status: "passed" | "blocked";
  bindingAttestations: BindingAttestation[];
  harnessVersion: string;
  sdkProtocolVersion: string;
  policyDigest: string;
  errors: string[];
}

export interface ModelAttempt<T> {
  id: string;
  output: T;
  requestedBinding: ModelBinding;
  requestedBindingDigest: string;
  orderedInputArtifactIds: [string, ...string[]];
  contextSelectionManifestDigest: string;
  before: BindingAttestation;
  after: BindingAttestation;
  actual: {
    agentId: string;
    providerId: string;
    modelId: string;
    sessionId: string;
    messageId: string;
    observationAuthority: "session" | "response";
  };
}

export interface HarnessModelRunner {
  preflight(plan: {
    requiredRoles: ModelRole[];
    bindings: Partial<Record<ModelRole, ModelBinding>>;
  }): Promise<ModelPreflight>;
  invoke<T>(request: {
    runId: string;
    stepId: string;
    attempt: number;
    role: ModelRole;
    binding: ModelBinding;
    inputArtifactIds: [string, ...string[]];
    contextSelectionManifestDigest: string;
    jsonSchema: object;
  }): Promise<ModelAttempt<T>>;
}
