# Evidence and disproof contract

Inspect, when applicable: upstream validation and type constraints; caller preconditions; flags/defaults/environment branches; downstream recovery, retries, transactions, and cleanup; existing path tests; equivalent code that establishes intent; generated/unreachable/test-only classification; and whether the behavior existed at the base revision.

Severity requires:

- Critical: reproduction/failing test, deterministic tool result, or complete high-confidence path proof tied to data loss, security, outage, or broken core behavior.
- Major: direct path evidence plus a targeted check, existing test contradiction, or complete static proof tied to material behavior.
- Minor: direct repository evidence of a bounded convention or maintainability regression.

Reject generic best practices, unnamed test requests, formatting-tool overlap, unchanged unrelated defects, unsupported assumptions, stale locations, duplicate root causes, and fixes that conflict with authoritative requirements.

Blocking is independent of severity. It additionally requires a current changed location, demonstrated reachability and material impact, surrounding callers/config/tests, completed disproof, a contrastive failure/tool result/complete static path, an isolated verifier confirmation, high confidence, and no unresolved material assumption. If any invariant fails, return non-blocking or dismiss; never infer blocker status from severity.
