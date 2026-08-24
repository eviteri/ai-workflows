# Harness worker handoff

The coordinator starts a harness-driven PR review with `review --bitbucket-pr ... --prepare`. EV stops after deterministic acquisition, profiling, coverage, and context selection and writes `analysis-packet.json` under the reported run directory.

Pass that complete packet unchanged to `ev-risk-analyzer`. The analyzer returns an unsigned strict `analysis_response` JSON object containing the packet `runId`, `reviewRevision`, and `packetDigest`; Copilot/OpenCode provenance; exactly one `unitResults` item per packet unit; exactly one `dimensionResults` item per planned dimension; and deduplicated `candidates` and `evidence`. A required dimension cannot be marked not applicable. A unit with candidates uses `candidates_proposed`; a reviewed unit without candidates uses `no_finding`; excluded or unsupported units use `not_applicable`.

Save only that JSON response and run:

```bash
ev-ultra-review submit-analysis <run-id> --artifact <analysis-response.json>
```

EV computes the response digest, rejects incomplete/stale/cross-wired output, commits the accepted result, and writes `verification-packet.json`. Pass the unchanged verification packet to a separate `ev-finding-verifier` context. Its unsigned strict `verification_response` must contain one disposition for every candidate and every Jira criterion. A verified candidate needs committed validation evidence, explicit attempted disproof, medium/high confidence, and bounded remediation direction. `needs_information`, `not_verified`, and `blocked` are honest terminal states; they prohibit clean publication.

Save the verifier response and run:

```bash
ev-ultra-review submit-verification <run-id> --artifact <verification-response.json>
```

Workers never edit packet digests, ledger files, state projections, or reports. They never invoke submission commands themselves. The coordinator owns file handoff and invokes EV; only the TypeScript core validates responses and advances stages.
