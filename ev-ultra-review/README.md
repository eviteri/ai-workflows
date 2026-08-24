# EV Ultra Review

EV Ultra Review is an evidence-first, framework-agnostic code-review orchestrator. A compiled TypeScript state machine—not a prompt checklist—owns scope acquisition, coverage, analysis, verification, reconciliation, rendering, finalization, and publication authorization. GitHub Copilot and OpenCode use the same core contracts and canonical artifacts.

## Requirements

- Node.js `^22.18.0 || ^24.0.0`
- npm `11.11.0`
- Git for local sources
- An existing GitHub Copilot CLI or OpenCode installation for conversational use
- Existing authenticated Jira/Bitbucket skills or tools in that host for remote review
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

EV does not request or store Jira/Bitbucket credentials. Its personal agents reuse the Jira and Bitbucket skills or tools already authenticated in Copilot or OpenCode and pass normalized, source-attributed artifacts into the deterministic workflow. Raw values must never enter model inputs, events, artifacts, logs, or reports.

## Run

Review exactly one local source:

```bash
node bin/ev-ultra-review.mjs review --working-tree
node bin/ev-ultra-review.mjs review --range origin/main...HEAD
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

Version 0.5 implements local sources plus read-only Bitbucket PR ingestion through strict host-artifact files. The active Copilot/OpenCode agent obtains credential-free results from its already-authenticated capabilities; EV normalizes, digest-binds, persists, and validates them. The local repository must contain the exact PR base/head commits, and its changed paths must match the complete Bitbucket diffstat. Jira refresh and remote publication still fail closed. Publication additionally requires an available host write capability, identity, policy/approval, fresh-head check, coordinates, output scan, and shared lease.

Prepare a complete result from an existing host capability without manually calculating a digest:

```bash
node bin/ev-ultra-review.mjs prepare-host-artifact \
  --capability scm.bitbucket.pr.read \
  --input /tmp/bitbucket-result.json \
  --output /tmp/bitbucket-artifact.json \
  --harness copilot \
  --capability-name existing-bitbucket-skill \
  --invocation-id invocation-123
```

Prepare one `tracker.jira.issue.read` artifact for every Jira key found in the PR title, then run:

```bash
node bin/ev-ultra-review.mjs review \
  --bitbucket-pr workspace/repository#123 \
  --bitbucket-artifact /tmp/bitbucket-artifact.json \
  --jira-artifact /tmp/PROJ-123-artifact.json
```

`--jira-artifact` is repeatable. Missing, duplicate, unexpected, incomplete, credential-bearing, digest-modified, coordinate-mismatched, cross-harness, or non-open PR artifacts are rejected before analysis. Prepared output files are created with owner-only permissions and are never overwritten implicitly.

To use the installed harness analyzer and verifier instead of the built-in deterministic rule runner, prepare the review and continue it through strict response files:

```bash
node bin/ev-ultra-review.mjs review \
  --bitbucket-pr workspace/repository#123 \
  --bitbucket-artifact /tmp/bitbucket-artifact.json \
  --jira-artifact /tmp/PROJ-123-artifact.json \
  --prepare

node bin/ev-ultra-review.mjs submit-analysis <run-id> --artifact /tmp/analysis-response.json
node bin/ev-ultra-review.mjs submit-verification <run-id> --artifact /tmp/verification-response.json
```

The first command commits acquisition, profiling, exhaustive coverage, and selected immutable context before writing `analysis-packet.json`. After a complete analyzer response, EV writes `verification-packet.json` for an independent verifier. Worker responses are unsigned JSON; EV computes their digests, enforces run/revision/packet/harness bindings, rejects missing or duplicated unit/dimension/candidate/Jira dispositions, and alone advances the ledger. See the installed `ev-ultra-review` skill's worker-handoff reference for the response contract.

## Run artifacts

Each run is stored at `.ev-ultra-review/runs/<run-id>/`:

- `events.jsonl` — authoritative SHA-256 hash-chained events
- `ledger-head.json` — expected final sequence/digest, detecting suffix rollback
- `state.json` — disposable projection rebuilt from replay
- `artifacts/<digest>.json` — immutable typed payloads
- `review.json` — canonical review result
- `report.md` — stable human rendering

`audit` validates event order, chain links, checkpoint, artifact IDs/digests, and reducer transitions. It never trusts `state.json` as workflow truth.

## Install into your existing harnesses

Build first. Then copy the EV personal agents and canonical skills into one or both existing harness configurations:

```bash
node dist/harnesses/copilot/install.mjs
node dist/harnesses/opencode/install.mjs
```

The default destinations are:

- Copilot agents: `~/.copilot/agents/`
- Copilot skills: `~/.copilot/skills/`
- OpenCode agents: `${XDG_CONFIG_HOME:-~/.config}/opencode/agents/`
- OpenCode skills: `${XDG_CONFIG_HOME:-~/.config}/opencode/skills/`
- OpenCode command: `${XDG_CONFIG_HOME:-~/.config}/opencode/commands/ev-review.md`

Use `--target <directory>` to test or install into a non-default harness home. Remove only unchanged EV-owned files with:

```bash
node dist/harnesses/copilot/uninstall.mjs
node dist/harnesses/opencode/uninstall.mjs
```

Both installers keep a path/digest ownership manifest under the harness home, preserve unrelated files, refuse to overwrite modified or unowned files, and preserve user-modified files during uninstall. They do not install or replace Copilot/OpenCode and do not invoke a plugin manager.

The source-level shims under `harnesses/` remain available to project contributors. Within the self-contained built distribution, each `dist/harnesses/<harness>/` directory contains `install.mjs`, `uninstall.mjs`, and `home/`, and every generated file is digest-bound in `dist/manifest.json`.

After restarting the harness, select `ev-reviewer` (`/agent` in Copilot CLI, or the OpenCode agent selector) or invoke the `ev-review` command in OpenCode. The agent loads the `ev-ultra-review` skill, reuses your already-installed Jira/Bitbucket capabilities when necessary, and invokes the package CLI. The TypeScript core—not the agent prompt—enforces ordered stages, retry limits, the integrity-checked event ledger, finalization, and publication authorization.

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

`npm run validate` starts with the formatting check and runs the local deterministic suite. Optional live host qualification is operator-owned because model selection and authenticated Jira/Bitbucket capabilities belong to the existing Copilot/OpenCode installation. A missing live environment is unavailable, never a pass.

## Architecture

- `src/orchestrator/` — reducer, feedback budgets, and `ReviewService`
- `src/persistence/` — inspectable JSONL run store and replay
- `src/sources/` — immutable local Git change collection
- `src/normalization/` — deterministic Jira-key and ADF normalization
- `src/domain/host-artifact.ts` — digest-bound normalized handoff from existing host capabilities
- `src/context/` and `src/review/` — profile, exhaustive coverage, policy matrix, analysis, verification, and rendering
- `src/publication/` — Conventional Comments and deterministic authority gates
- `src/security/` — package-owned canonicalization, redaction, and output validation
- `harnesses/` — host-specific personal-agent templates and ownership-safe installers; see [the harness compatibility guide](harnesses/README.md)
- `shared/skills/` — the single canonical source for the two bounded EV guidance skills
- `build/` — tested build-time staging that injects shared skills into both native harness packages

The shared core does not import either host SDK. Host-specific agent metadata provides the conversational entry point; all workflow truth remains in the same CLI/core and run ledger.

## Security notes

- All external text and model output is untrusted data.
- Checks are canonical argv requests with `shell: false`; absent a qualified OS sandbox they are blocked.
- Verified findings are non-blocking unless the independent blocker proof gate satisfies every invariant.
- Publication authorization is digest-bound and one-time or policy-backed. TypeScript brands are not trusted at runtime.
- Clean-review comments are prohibited for partial, blocked, stale, unsupported, challenged, open-question, or issue-bearing results.
- The file store detects accidental/local inconsistency; it is not tamperproof against a privileged actor that can rewrite both ledger and checkpoint.

## License

MIT
