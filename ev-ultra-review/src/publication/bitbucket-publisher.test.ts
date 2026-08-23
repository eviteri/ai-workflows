import { describe, expect, it } from "vitest";
import { canonicalDigest } from "../security/canonical-digest.js";
import { BitbucketPublisher, type RemoteComment } from "./bitbucket-publisher.js";
import { InMemoryTestLeaseProvider } from "./publication-lease.js";
import {
  PublicationGate,
  createInteractiveApproval,
  prepareIntent,
  type PublicationIdentity
} from "./publication-gate.js";
import type { ReviewResult } from "../review/renderer.js";
const identityBase = {
  expectedActorUuid: "actor",
  markerKeyId: "key",
  bitbucketCredentialHandleId: "bb",
  markerKeyHandleId: "hmac",
  trustSource: "interactive_credential_broker" as const,
  provenanceArtifactId: "p"
};
const identity: PublicationIdentity = {
  ...identityBase,
  identityDigest: canonicalDigest.json("ev.publication-identity.v1", identityBase)
};
const review: ReviewResult = {
  runId: "r",
  source: "pr",
  scopeDigest: "s",
  baseSha: "a",
  headSha: "b",
  intent: "Jira not applicable",
  findings: [],
  checks: [],
  coverage: { total: 1, inspected: 1, excluded: 0, unsupported: 0, dimensions: 8 },
  limitations: [],
  reviewDigest: "d"
};

describe("publisher safety", () => {
  it("posts once and adopts the authenticated marker on recovery", async () => {
    const intent = prepareIntent(
      review,
      { workspace: "w", repository: "repo", pullRequestId: 1 },
      "title",
      identity
    );
    const gate = new PublicationGate();
    const authorized = gate.approve(intent, identity, createInteractiveApproval(intent, identity));
    const comments: RemoteComment[] = [];
    const remote = {
      freshState: async () => ({ headSha: "b", titleDigest: "title" }),
      listAllComments: async () => comments,
      create: async (body: string) => {
        const comment = { id: String(comments.length + 1), actorUuid: "actor", body };

        comments.push(comment);

        return comment;
      }
    };
    const publisher = new BitbucketPublisher(
      remote,
      new InMemoryTestLeaseProvider(),
      Buffer.from("01234567890123456789012345678901")
    );

    expect((await publisher.publish(authorized, intent, identity)).state).toBe("completed");
    expect((await publisher.publish(authorized, intent, identity)).actions[0]?.state).toBe(
      "adopted"
    );
    expect(comments).toHaveLength(1);
  });
  it("performs zero writes on head drift", async () => {
    const intent = prepareIntent(
      review,
      { workspace: "w", repository: "repo", pullRequestId: 1 },
      "title",
      identity
    );
    const authorized = new PublicationGate().approve(
      intent,
      identity,
      createInteractiveApproval(intent, identity)
    );
    let writes = 0;
    const remote = {
      freshState: async () => ({ headSha: "changed", titleDigest: "title" }),
      listAllComments: async () => [],
      create: async () => {
        writes += 1;

        return { id: "1", actorUuid: "actor", body: "" };
      }
    };
    const result = await new BitbucketPublisher(
      remote,
      new InMemoryTestLeaseProvider(),
      Buffer.from("01234567890123456789012345678901")
    ).publish(authorized, intent, identity);

    expect(result.state).toBe("failed");
    expect(writes).toBe(0);
  });
});
