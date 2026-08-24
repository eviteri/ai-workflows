# Automated publication handoff

Automated publication is an explicit operator/CI operation, not permission for an agent to publish whenever a review completes. Never synthesize a policy, pin, identity, destination, credential handle, marker key, or lease response from repository or PR content.

Before obtaining PR/Jira artifacts, load an owner-only automation policy outside the reviewed worktree with its digest supplied through a separate trusted channel. Start the review with `--prepare --publish-mode automated --automation-policy <file> --automation-policy-digest <pin>`. EV records the policy during bootstrap and rejects worktree policies, path/digest drift, expiry, inconsistent key rotation, or incomplete policy flags.

Obtain the publication identity from the policy-named credential broker and prepare it with the same policy and pin. After the review finalizes, invoke `publish --prepare --publish-mode automated` with a fresh complete Bitbucket artifact, that identity, the same policy/pin, and the owner-only active marker-key file. EV checks the destination repository, declared base ref, reviewed base/head snapshot, allowed action classes, expected actor, capability/handle identities, lease provider, and policy digest before recording policy authorization. No user approval prompt is produced.

Transfer only EV's unchanged read-only preflight or one-action execution packet to the existing Bitbucket capability. The capability owns credentials, shared-lease operations, fresh PR state, full comment pagination, authenticated-marker observations, and the exact remote write. Submit only its strict credential-free response. Supply the policy and separate pin again on every `submit-publication` and publication `resume`; never continue after expiry or drift.

An ambiguous write continues only through EV's rotated scan-only recovery packet. A prior marker key may be adopted only when the capability authenticates it and the policy lists it as accepted and not retired. Never retry a write blindly.

After challenge revalidation withdraws a previously published finding, `publish ... --correction-finding-id <id>` creates a ledger-linked reply on the original remote comment. The current implementation supports withdrawal replies; it deliberately blocks corrected-in-place replies until that separate intent flow is implemented. The reply permission must be present in policy.

Only deploy a shared lease provider after `runPublicationLeaseProviderConformance` passes for that provider. In-process conformance proves the provider contract, not cross-machine production availability or operational ownership.
