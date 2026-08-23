# EV Ultra Review

EV Ultra Review is an evidence-first, framework-agnostic code-review orchestrator. A compiled TypeScript state machine—not a prompt checklist—owns scope acquisition, coverage, analysis, verification, reconciliation, rendering, finalization, and publication authorization. GitHub Copilot and OpenCode use the same core contracts and canonical artifacts.

## Requirements

- Node.js `^22.18.0 || ^24.0.0`
- npm `11.11.0`
- Git for local sources
- A qualified host/profile for live Copilot or OpenCode model work
- Qualified Jira/Bitbucket credentials and capability bindings for remote review
- A qualified cross-machine lease provider for automated publication

The package never installs dependencies in a reviewed repository and never executes command text sourced from a PR, Jira issue, source comment, or model response.

## Install and build

```bash
npm ci
npm run format:check
npm run typecheck
npm run lint
npm run build
```

`bin/ev-ultra-review.mjs` is a thin launcher. It reads `dist/manifest.json`, verifies the CLI bundle digest, and imports the compiled TypeScript entrypoint. Run `npm run build` after source changes.

## Configuration

Non-secret configuration may be placed in `.ev-ultra-review/config.json`. Unknown keys are rejected. See `config/workflow-policy.json`, `config/finding-policy.json`, and `config/automation-policy.example.json` for the versioned defaults and automation-policy shape.

Secrets are runtime-only. Production integrations should provide opaque credential handles through the host credential broker; raw values must never enter model inputs, events, artifacts, logs, or reports. `config/skill-sources.json` separates reviewed text guidance from package-owned executable providers.

## Run

Review exactly one local source:

```bash
node bin/ev-ultra-review.mjs review --working-tree --harness copilot
node bin/ev-ultra-review.mjs review --range origin/main...HEAD --harness opencode
node bin/ev-ultra-review.mjs review --branch feature --target origin/main
```

Inspect or audit a run:

```bash
node bin/ev-ultra-review.mjs inspect <run-id>
node bin/ev-ultra-review.mjs inspect <run-id> --json
node bin/ev-ultra-review.mjs audit <run-id>
node bin/ev-ultra-review.mjs resume <run-id>
```

Record human counterevidence:

```bash
node bin/ev-ultra-review.mjs challenge <run-id> <finding-id> --statement "The caller rejects this value before the changed path."
```

The default `review` operation is read-only except for ignored local run artifacts under `.ev-ultra-review/runs/`. Working-tree analysis reads accepted immutable bytes and carries the documented non-atomic snapshot limitation. `.ev-ultra-review/**` is always excluded from scope, even without a `.gitignore`.

Remote PR review, Jira refresh, and publication fail closed until the required provider, identity, policy/approval, fresh-head check, coordinates, output scan, and shared lease are configured. They never silently fall back to weaker local or interactive authority.

## Run artifacts

Each run is stored at `.ev-ultra-review/runs/<run-id>/`:

- `events.jsonl` — authoritative SHA-256 hash-chained events
- `ledger-head.json` — expected final sequence/digest, detecting suffix rollback
- `state.json` — disposable projection rebuilt from replay
- `artifacts/<digest>.json` — immutable typed payloads
- `review.json` — canonical review result
- `report.md` — stable human rendering

`audit` validates event order, chain links, checkpoint, artifact IDs/digests, and reducer transitions. It never trusts `state.json` as workflow truth.

## Harness installation

Build first, then install OpenCode project components:

```bash
node harnesses/opencode/install.mjs --target /path/to/project
node harnesses/opencode/install.mjs --target /path/to/project --uninstall
```

The OpenCode installer copies the bundled runtime without running a package manager. Its ownership manifest records every path/digest; reinstall is idempotent, unrelated files are preserved, modified owned files block upgrades unless explicitly forced, and uninstall preserves modified files.

Copilot personal-plugin lifecycle delegates to the official CLI plugin manager:

```bash
node harnesses/copilot/install.mjs
node harnesses/copilot/install.mjs --update
node harnesses/copilot/install.mjs --uninstall
```

The installed CLI/SDK pair and model profile must pass live qualification. Worker agents have no tools; the coordinator receives only the four application-owned EV tools. Omitted Copilot tools are never treated as restrictive, so every agent file contains an explicit list.

## Test and validation

```bash
npm run format:check
npm run typecheck
npm run lint
npm run test
npm run eval
npm run qualify
npm run build
npm run smoke:copilot
npm run smoke:opencode
npm run pack
```

Use `npm run format` to format maintained project files. Prettier and ESLint exclude dependencies, generated bundles, coverage, package archives, and `.ev-ultra-review/` runtime state. ESLint requires ordinary functions and callbacks to use arrow expressions; class and interface methods retain method syntax where arrow syntax is not semantically equivalent.

`npm run validate` starts with the formatting check and runs the local deterministic suite. Live model/provider qualification is intentionally separate because it needs authenticated host accounts, qualification ownership, independent fixture/oracle signoff, and non-expired model profiles. A missing live environment is reported as unavailable, never as a pass.

## Architecture

- `src/orchestrator/` — reducer, feedback budgets, and `ReviewService`
- `src/persistence/` — inspectable JSONL run store and replay
- `src/adapters/` — Git, Jira ADF, Bitbucket, HTTP, and capability contracts
- `src/context/` and `src/review/` — profile, exhaustive coverage, policy matrix, analysis, verification, and rendering
- `src/publication/` — Conventional Comments and deterministic authority gates
- `src/security/` — package-owned canonicalization, redaction, and output validation
- `harnesses/` — host-specific adapters, native package templates, and installers; see [the harness compatibility guide](harnesses/README.md)
- `shared/skills/` — the single canonical source for the two bounded EV guidance skills
- `build/` — tested build-time staging that injects shared skills into both native harness packages

The shared core does not import either host SDK and never switches on a harness name. Harness composition injects the `HarnessModelRunner` boundary, and strict bindings block on unavailable or mismatched provider/model/variant observations.

## Security notes

- All external text and model output is untrusted data.
- Checks are canonical argv requests with `shell: false`; absent a qualified OS sandbox they are blocked.
- Verified findings are non-blocking unless the independent blocker proof gate satisfies every invariant.
- Publication authorization is digest-bound and one-time or policy-backed. TypeScript brands are not trusted at runtime.
- Clean-review comments are prohibited for partial, blocked, stale, unsupported, challenged, open-question, or issue-bearing results.
- The file store detects accidental/local inconsistency; it is not tamperproof against a privileged actor that can rewrite both ledger and checkpoint.

## License

MIT
