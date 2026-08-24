# Host qualification handoff

Host qualification verifies the credential-free contracts exposed by the user's existing Copilot or OpenCode installation. EV never asks for, receives, stores, or tests raw Jira/Bitbucket credentials.

Create a short-lived request with `prepare-host-qualification --harness <copilot|opencode> --output <request.json>`. Pass it unchanged to the installed `ev-host-qualifier` agent (or OpenCode's `ev-qualify` command). The qualifier must probe exactly the five requested capabilities: Bitbucket PR read, Jira issue read, Bitbucket comment write, publication identity broker, and the shared publication lease.

Each response capability entry identifies the installed capability name and invocation, declares `credentialBoundary: "host_owned"`, binds credential-free evidence by digest, and reports either `synthetic_contract` or `non_production_live`. A live probe must name its non-production target. Never probe publication against a production PR. Lease evidence must come from the provider's execution of EV's conformance contract and report ownership, mutual exclusion, renewal, release, and stale-fence rejection.

Return this exact shape with one capability entry for every ID listed in the request (angle-bracket values describe data to supply and are not literal values):

```json
{
  "schemaVersion": 1,
  "kind": "host_qualification_response",
  "requestDigest": "<request.requestDigest>",
  "harness": "copilot",
  "capturedAt": "<ISO-8601>",
  "coordinatorCapabilityName": "<installed coordinator name>",
  "coordinatorInvocationId": "<invocation ID>",
  "capabilities": [
    {
      "capabilityId": "scm.bitbucket.pr.read",
      "capabilityName": "<installed capability name>",
      "invocationId": "<probe invocation ID>",
      "probeMode": "synthetic_contract",
      "status": "passed",
      "credentialBoundary": "host_owned",
      "artifactId": "<credential-free evidence artifact ID>",
      "evidenceDigest": "<64 lowercase hex characters>"
    }
  ],
  "leaseConformance": {
    "providerId": "<provider ID>",
    "checks": ["ownership", "mutual_exclusion", "renewal", "release", "stale_fence_rejection"],
    "firstFencingTokenDigest": "<64 lowercase hex characters>",
    "secondFencingTokenDigest": "<different 64 lowercase hex characters>",
    "evidenceArtifactId": "<credential-free conformance artifact ID>"
  }
}
```

For a `non_production_live` capability entry, also include `"nonProductionTarget": "<target name>"`. Do not include that field for a synthetic probe.

Save the strict `host_qualification_response` and run `submit-host-qualification --request <request.json> --artifact <response.json> --output <report.json>`. EV rejects expiry, request/harness drift, missing or duplicate capabilities, unknown fields, unsafe output, incomplete lease evidence, and credential-shaped payloads.

`contract_ready` means all reported synthetic contracts passed. `non_production_live_qualified` means all five reported probes ran against named non-production targets. Neither result is production authorization: reports always say `liveProductionQualification: "not_claimed"`. An automation policy pins one current report and minimum level. Production release additionally needs a separate owner-created authorization pinned to that policy, qualification, harness, and destination, plus any organization-required approval.

EV appends accepted reports to `.ev-ultra-review/qualifications/<harness>/history.jsonl`. Use `qualification-status --harness <harness>` to surface current, due-soon, expired, or missing state. Use `check-host-qualification --harness <harness> --require <contract_ready|non_production_live_qualified>` as a fail-closed CI/release gate. Never edit the history or `latest.json`; a digest-chain mismatch requires investigation and fresh qualification rather than repair by hand.

For release evidence, invoke `release-gate --harness <harness> --require <level> --owner-id <owner>`. It runs deterministic evals, scans release files and eval outputs for patterns and contextual entropy, and binds their digests with the package manifest and current qualification into an expiring manifest. It always records `liveModelQualification: "not_run"` and `productionAuthorized: false`; do not represent that preliminary manifest as production qualification.
