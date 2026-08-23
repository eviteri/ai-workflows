export type CapabilityId =
  | "scm.bitbucket.pr.read"
  | "scm.bitbucket.comment.write"
  | "tracker.jira.issue.read"
  | "tracker.jira.document.parse"
  | "review.presentation";

export interface GuidanceBinding {
  kind: "guidance";
  capabilityId: CapabilityId;
  sourceId: string;
  path: string;
  digest: string;
  guidanceSchemaVersion: string;
  allowedTopics: string[];
  qualificationArtifactId: string;
}

export interface CapabilityProviderManifest {
  kind: "executable_provider";
  providerId: string;
  capabilityId: CapabilityId;
  capabilityVersion: string;
  adapterProvider: {
    entrypoint: string;
    digest: string;
    operationSchemas: Record<string, object>;
    declaredPermissions: string[];
    adapterSchemaVersion: string;
    upstreamContract: {
      service: string;
      basePath: string;
      fixtureDigest: string;
      qualifiedAt: string;
    };
  };
  conformanceArtifactId: string;
  allowedOperations: string[];
}

export type CapabilityBinding = GuidanceBinding | CapabilityProviderManifest;

export const resolveCapability = (
  capabilityId: CapabilityId,
  bindings: CapabilityBinding[]
): CapabilityBinding | undefined => {
  const matching = bindings.filter((item) => item.capabilityId === capabilityId);
  const executables = matching.filter(
    (item): item is CapabilityProviderManifest => item.kind === "executable_provider"
  );

  if (executables.some((item) => !item.providerId.startsWith("ev-core-"))) {
    throw new Error("V1 rejects third-party executable providers");
  }

  if (executables.length > 1) {
    throw new Error(`Ambiguous executable providers for ${capabilityId}`);
  }

  return executables[0] ?? (matching.length === 1 ? matching[0] : undefined);
};
