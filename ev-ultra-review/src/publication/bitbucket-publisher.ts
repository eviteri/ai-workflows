import { randomUUID } from "node:crypto";
import { canonicalDigest, constantTimeEqual } from "../security/canonical-digest.js";
import { validateOutput } from "../security/redaction.js";
import type {
  AuthorizedPublication,
  PublicationAction,
  PublicationIdentity,
  PublicationIntent
} from "./publication-gate.js";
import { signMarker } from "./publication-gate.js";
import type { PublicationLeaseProvider } from "./publication-lease.js";

export interface RemoteComment {
  id: string;
  actorUuid: string;
  body: string;
}

export interface PublicationRemote {
  freshState(): Promise<{ headSha: string; titleDigest: string }>;
  listAllComments(): Promise<RemoteComment[]>;
  create(
    body: string,
    coordinate?: { path: string; from?: number; to?: number }
  ): Promise<RemoteComment>;
}

export interface PublishResult {
  state: "completed" | "partial" | "failed";
  actions: Array<{
    publicationKey: string;
    state: "posted" | "adopted" | "unknown" | "blocked";
    remoteId?: string;
    reason?: string;
  }>;
}

interface ParsedMarker {
  publicationKey: string;
  payloadDigest: string;
  expectedActorUuid: string;
  markerKeyId: string;
  mac: string;
}

const markerText = (
  action: PublicationAction,
  identity: PublicationIdentity,
  mac: string
): string => {
  const marker = {
    version: 1,
    publicationKey: action.publicationKey,
    payloadDigest: action.payloadDigest,
    expectedActorUuid: identity.expectedActorUuid,
    markerKeyId: identity.markerKeyId,
    mac
  };

  return `<!-- ev-ultra-review:${Buffer.from(JSON.stringify(marker)).toString("base64url")} -->`;
};

const parseMarker = (body: string): ParsedMarker | undefined => {
  const match = body.match(/<!-- ev-ultra-review:([A-Za-z0-9_-]+) -->/);

  if (!match?.[1]) {
    return;
  }

  try {
    return JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")) as ParsedMarker;
  } catch {
    return;
  }
};

export class BitbucketPublisher {
  constructor(
    private readonly remote: PublicationRemote,
    private readonly leases: PublicationLeaseProvider,
    private readonly markerKey: Uint8Array
  ) {}

  async publish(
    authorization: AuthorizedPublication,
    intent: PublicationIntent,
    identity: PublicationIdentity
  ): Promise<PublishResult> {
    const expectedReplay = canonicalDigest.json("ev.publication-replay-token.v1", {
      intent: intent.intentDigest,
      identity: identity.identityDigest,
      authorizationArtifactId: authorization.authorizationArtifactId
    });

    if (
      authorization.intentDigest !== intent.intentDigest ||
      authorization.publicationIdentityDigest !== identity.identityDigest ||
      !constantTimeEqual(authorization.replayTokenDigest, expectedReplay)
    ) {
      throw new Error("Forged or stale publication authorization");
    }

    if (
      intent.actions.length === 0 ||
      new Set(intent.actions.map((item) => item.kind)).size !== 1
    ) {
      throw new Error("Publication intent must contain exactly one action class");
    }

    for (const action of intent.actions) {
      if (
        canonicalDigest.json("ev.publication-payload.v1", action.body) !== action.payloadDigest ||
        validateOutput(action.body).length
      ) {
        throw new Error("Publication payload validation failed");
      }

      if (action.kind === "inline_create" && (!action.path || !action.line)) {
        throw new Error("Invalid inline coordinate");
      }
    }

    const leaseKey = `${intent.destination.workspace}/${intent.destination.repository}#${intent.destination.pullRequestId}@${intent.headSha}`;
    const lease = await this.leases.acquire(leaseKey, randomUUID(), 30_000);
    const results: PublishResult["actions"] = [];

    try {
      for (const action of intent.actions) {
        if (!(await this.leases.isHeld(lease))) {
          results.push({
            publicationKey: action.publicationKey,
            state: "unknown",
            reason: "publication lease lost"
          });
          break;
        }

        const state = await this.remote.freshState();

        if (state.headSha !== intent.headSha || state.titleDigest !== intent.titleDigest) {
          results.push({
            publicationKey: action.publicationKey,
            state: "blocked",
            reason: "head/title drift"
          });
          break;
        }

        const mac = signMarker(intent, action, identity, this.markerKey);
        const matches = (await this.remote.listAllComments()).filter(
          (comment) => parseMarker(comment.body)?.publicationKey === action.publicationKey
        );

        if (matches.length > 1) {
          results.push({
            publicationKey: action.publicationKey,
            state: "blocked",
            reason: "marker collision"
          });
          break;
        }

        const existing = matches[0];

        if (existing) {
          const marker = parseMarker(existing.body);

          if (
            !marker ||
            existing.actorUuid !== identity.expectedActorUuid ||
            marker.payloadDigest !== action.payloadDigest ||
            marker.markerKeyId !== identity.markerKeyId ||
            !constantTimeEqual(marker.mac, mac) ||
            !existing.body.startsWith(action.body)
          ) {
            results.push({
              publicationKey: action.publicationKey,
              state: "blocked",
              reason: "untrusted marker/body/actor collision"
            });
            break;
          }

          results.push({
            publicationKey: action.publicationKey,
            state: "adopted",
            remoteId: existing.id
          });
          continue;
        }

        try {
          const coordinate =
            action.kind === "inline_create"
              ? { path: action.path as string, to: action.line as number }
              : undefined;
          const posted = await this.remote.create(
            `${action.body}\n\n${markerText(action, identity, mac)}`,
            coordinate
          );

          if (posted.actorUuid !== identity.expectedActorUuid) {
            results.push({
              publicationKey: action.publicationKey,
              state: "unknown",
              remoteId: posted.id,
              reason: "unexpected remote actor"
            });
            break;
          }

          results.push({
            publicationKey: action.publicationKey,
            state: "posted",
            remoteId: posted.id
          });
        } catch {
          results.push({
            publicationKey: action.publicationKey,
            state: "unknown",
            reason: "ambiguous remote response; recovery scan required"
          });
          break;
        }
      }
    } finally {
      await this.leases.release(lease);
    }

    const complete =
      results.length === intent.actions.length &&
      results.every((item) => item.state === "posted" || item.state === "adopted");

    return {
      state: complete
        ? "completed"
        : results.some((item) => item.state === "posted" || item.state === "adopted")
          ? "partial"
          : "failed",
      actions: results
    };
  }
}
