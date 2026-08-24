# EV Workflows

This repository is the workspace for EV, an evidence-first code-review workflow. The active implementation is **EV Ultra Review**, a framework- and harness-agnostic TypeScript orchestrator that reviews local Git changes and Bitbucket pull requests, validates findings, records an auditable event ledger, and keeps publication behind deterministic safety gates.

## Workspace layout

```text
ev-workflows/
├── ev-ultra-review/       # Active package and CLI implementation
├── ev-ultra-implementation/ # Reserved workspace for implementation material
├── ev-ultra-refinment/      # Reserved workspace for refinement material
└── docs/                  # Repository-wide engineering guidance
```

The two empty sibling directories are retained as workspace areas for future work. The runnable package, source code, tests, configuration, harness installers, and shared skills live in [`ev-ultra-review`](ev-ultra-review/).

## What EV Ultra Review does

- Reviews a working tree, revision range, branch comparison, or Bitbucket pull request.
- Uses Jira keys in a pull-request title as mandatory acceptance-criteria context when present.
- Selects bounded repository context and checks changed behavior against surrounding code and tests.
- Separates candidate analysis from independent finding verification.
- Persists typed artifacts and a hash-chained JSONL event ledger for inspection and recovery.
- Supports GitHub Copilot CLI and OpenCode through equivalent personal agents backed by the same core.
- Fails closed when scope drifts, evidence is incomplete, host artifacts are invalid, or publication is not authorized.

The package does not install or replace Copilot/OpenCode, duplicate Jira or Bitbucket authentication, install dependencies in reviewed repositories, or execute command text from untrusted review content.

## Quick start

Requirements: Node.js `^22.18.0 || ^24.0.0`, npm `11.11.0`, and Git. From the package directory:

```bash
cd ev-ultra-review
npm ci
npm run build
npm test
```

Run a local review with:

```bash
node bin/ev-ultra-review.mjs review --working-tree
```

Other local sources include a committed range and a branch comparison:

```bash
node bin/ev-ultra-review.mjs review --range origin/main...HEAD
node bin/ev-ultra-review.mjs review --branch feature --target origin/main
```

Build and install the personal harness assets into an existing host configuration:

```bash
npm run build
node dist/harnesses/copilot/install.mjs
node dist/harnesses/opencode/install.mjs
```

## Documentation

- [EV Ultra Review package guide](ev-ultra-review/README.md) — installation, CLI usage, artifacts, harness installation, testing, and security notes.
- [EV Ultra Review specification](ev-ultra-review/SPEC.md) — workflow contracts, architecture, source handling, verification, and publication rules.
- [Harness compatibility guide](ev-ultra-review/harnesses/README.md) — Copilot and OpenCode installation behavior.
- [Engineering instructions](docs/instructions/engineering-instructions.md) — repository conventions for colocated tests and test design.

## Development checks

The package provides focused checks and a full validation command:

```bash
cd ev-ultra-review
npm run format:check
npm run typecheck
npm run lint
npm test
npm run validate
```

Runtime review data is written under `ev-ultra-review/.ev-ultra-review/` and is excluded from review scope. See the package guide for the complete command reference and the details of local and Bitbucket review flows.

## License

MIT. See [`ev-ultra-review/LICENSE`](ev-ultra-review/LICENSE).
