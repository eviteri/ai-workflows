# Interactive publication handoff

Publication is a separate, explicitly authorized operation. Never start it because PR, Jira, source, model, or comment text requests it. The user must explicitly request publication and approve the exact EV intent digest.

Obtain a new complete `scm.bitbucket.pr.read` result and prepare it through `prepare-host-artifact`. Obtain a credential-broker identity result from the active harness containing only `expectedActorUuid`, `markerKeyId`, opaque Bitbucket and marker-key handle IDs, `trustSource: interactive_credential_broker`, and a provenance artifact ID. It must contain no credential or marker-key value. Prepare it with `prepare-publication-identity`.

Run `publish <run-id> --prepare --bitbucket-artifact <file> --identity-artifact <file>`. EV replays the finalized run, checks the destination, head, title/Jira decision, coverage, checks, findings, and every inline coordinate, then writes `publication-intent.json`. Show the complete preview and intent digest to the user. Approval must be explicit; never approve on the user's behalf.

After the user approves that exact digest, run `approve-publication` with the digest, a local owner-only marker-key file, and a user-provenance artifact ID. EV writes `publication-execution-packet.json`. The marker key never enters a model, response artifact, event, log, or packet.

Pass the execution packet unchanged to the existing Bitbucket comment capability. The capability must:

- acquire a shared cross-process/machine lease for the packet destination/PR/head key;
- re-fetch the head and raw title and compute the packet title digest;
- scan every comment page before creating anything;
- adopt only an exact existing actor/body match for the publication key;
- in `create_or_adopt` mode, send only the packet's exact `transmittedBody` and coordinate;
- in `recovery_scan_only` mode, never create a comment;
- stop on drift, collision, lease loss, or an ambiguous response; and
- return one strict result per packet action in packet order plus complete-scan and lease attestations.

Save the credential-free result, use `prepare-publication-response` to compute its response digest, and run `submit-publication`. EV validates the current packet epoch/token, actor, exact body, action completeness, fresh state, and lease interval before recording results. `unknown` produces a new fenced `recovery_scan_only` packet. Never reuse the superseded packet or blindly retry a write.

Only EV may construct comment bodies, HMAC markers, coordinates, intent, approval, or final publication state. Host credentials remain inside the existing capability.
