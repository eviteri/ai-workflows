import { describe, expect, it } from "vitest";
import { resolveCapability, type CapabilityProviderManifest } from "./capability-provider.js";

const provider = (id: string): CapabilityProviderManifest => ({
  kind: "executable_provider",
  providerId: id,
  capabilityId: "scm.bitbucket.pr.read",
  capabilityVersion: "1",
  adapterProvider: {
    entrypoint: "x",
    digest: "d",
    operationSchemas: {},
    declaredPermissions: ["read"],
    adapterSchemaVersion: "1",
    upstreamContract: {
      service: "bitbucket",
      basePath: "/2.0",
      fixtureDigest: "f",
      qualifiedAt: "2026-08-23"
    }
  },
  conformanceArtifactId: "c",
  allowedOperations: ["readPr"]
});

describe("capability resolution", () => {
  it("rejects third-party executables and ambiguity", () => {
    expect(() => resolveCapability("scm.bitbucket.pr.read", [provider("third-party")])).toThrow(
      /third-party/
    );
    expect(() =>
      resolveCapability("scm.bitbucket.pr.read", [provider("ev-core-a"), provider("ev-core-b")])
    ).toThrow(/Ambiguous/);
  });
});
