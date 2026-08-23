# Context selection contract

Use this priority order within the committed budget:

1. Changed hunk and containing symbol or structural block.
2. Directly referenced definitions, schemas, feature flags, and configuration.
3. Direct callers/consumers and public interface declarations.
4. Tests and fixtures that exercise the changed path.
5. Repository instructions and acceptance-criteria artifacts supplied by the core.
6. Analogous implementations only when they resolve a named ambiguity.

For equal-priority candidates, order by call/dependency distance, changed-symbol overlap, repository-relative path byte order, source location, and artifact digest. The core-supplied `ContextRequirement` controls minimum cardinality and caller/config/test closure; it is not advisory.

Return an evidence request when a mandatory item is absent. State optional omissions as limitations. Do not claim to have inspected artifacts omitted by host compaction or committed after the model invocation.
