# EV Ultra Review

EV Ultra Review is an evidence-first, framework-agnostic code-review orchestrator. A compiled TypeScript state machine—not a prompt checklist—owns scope acquisition, coverage, analysis, verification, reconciliation, rendering, finalization, and publication authorization. GitHub Copilot and OpenCode use the same core contracts and canonical artifacts.

## Requirements

- Node.js `^22.18.0 || ^24.0.0`
- npm `11.11.0`
- Git for local sources
- An existing GitHub Copilot CLI or OpenCode installation for conversational use
- Existing authenticated Jira/Bitbucket skills or tools in that host for remote review
- A qualified cross-machine lease provider for publication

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

Non-secret configuration may be placed in `.ev-ultra-review/config.json`. Unknown keys are rejected. See `config/workflow-policy.json`, `config/finding-policy.json`, and `config/automation-policy.example.json` for the versioned defaults and automation-policy shape. Automated authority uses a separate pin plus either an owner-only policy outside the reviewed worktree or a policy at an exact verified protected-base commit; PR-head configuration cannot grant it.

EV does not request or store Jira/Bitbucket credentials. Its personal agents reuse the Jira and Bitbucket skills or tools already authenticated in Copilot or OpenCode and pass normalized, source-attributed artifacts into the deterministic workflow. Raw credential and marker-key values must never enter model inputs, events, artifacts, logs, or reports.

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
node bin/ev-ultra-review.mjs eval
```

Record human counterevidence:

```bash
node bin/ev-ultra-review.mjs challenge <run-id> <finding-id> --statement "The caller rejects this value before the changed path."
```

For a finalized harness review, this preserves the old revision, invalidates verification through finalization, and writes a challenge-bound `verification-packet.json`. Run the independent verifier again and submit it with `submit-verification`; confirmed, downgraded, withdrawn, and needs-information outcomes remain explicit ledger artifacts.

The default `review` operation is read-only except for ignored local run artifacts under `.ev-ultra-review/runs/`. Working-tree acquisition records repository/index identity, before/after porcelain state, per-file `lstat`/open-handle/`fstat` evidence, exact byte digests, and non-followed symlink dispositions; it retries ordinary drift three times and carries the documented non-atomic hostile-process limitation. Finalization re-collects the live scope and marks drift stale. Committed ranges read bytes from the selected head Git object rather than the current checkout. `.ev-ultra-review/**` is always excluded from scope, even without a `.gitignore`.

Version 0.5 implements local sources plus read-only Bitbucket PR ingestion through strict host-artifact files. The active Copilot/OpenCode agent obtains credential-free results from its already-authenticated capabilities; EV normalizes, digest-binds, persists, and validates them. The local repository must have one unambiguous Bitbucket remote identity matching the PR destination, contain the exact PR base/head commits, and have changed paths matching the complete Bitbucket diffstat. Analysis reads committed Git objects at the verified head rather than the checkout. The check planner selects supported repository checks, records omitted checks, and routes execution through a disposable verified snapshot and a qualified sandbox; without a supplied qualified runtime, selected checks are truthfully blocked. Interactive publication is available through an exact, signed, credential-free harness handoff and fails closed unless the host capability supplies fresh state, a shared-lease attestation, and complete action results.

## Current implementation status

The package is suitable for local and read-only PR dogfooding plus guarded interactive and automated-publication integration. M1 is complete; substantial M2/M3 contracts and cross-harness packaging are implemented, but live production-harness qualification has not established M2. M4 and M5 are partial. Criterion-by-criterion tracking is in [SPEC.md section 25.1](SPEC.md#251-current-implementation-status).

Implemented and locally validated:

- local working-tree, range, and branch snapshots;
- read-only Bitbucket/Jira host-artifact ingestion with repository identity and base/head validation;
- deterministic eight-stage orchestration, coverage/context selection, strict analyzer/verifier handoffs, feedback budgets, challenge, Jira refresh, ledger replay/recovery, audit, and redacted metrics;
- Copilot and OpenCode agent/skill packaging plus ownership-safe install, upgrade, and uninstall flows;
- local Jira continuation through explicit Jira keys and matching host artifacts;
- targeted repository-check planning, exact canonical argv policy, disposable verified snapshots, and qualified-runtime execution;
- stage-worker lease epochs and fencing tokens that reject superseded responses without appending them;
- operator-pinned publication identity/approval authority, exact digest approval, HMAC-signed actions, lease-first read-only preflights, one-action execution packets, durable action states, and scan-only ambiguous-response recovery.

Partial or unavailable:

- a production-qualified sandbox executor is not bundled; selected checks are blocked unless the embedding harness supplies one;
- automated policy authority is operational, but production provider/live-harness qualification and the complete GA threshold suite remain outstanding;
- interactive publication requires an existing Bitbucket write capability and a qualified shared lease provider; this repository does not own or configure either service; and
- live Copilot/OpenCode model and cross-language behavioral qualification plus the complete GA fault/threshold suite remain outstanding.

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
  --jira-artifact /tmp/PROJ-123-artifact.json \
  --prepare
```

`--jira-artifact` is repeatable. Missing, duplicate, unexpected, incomplete, credential-bearing, digest-modified, coordinate-mismatched, cross-harness, or non-open PR artifacts are rejected before analysis. Prepared output files are created with owner-only permissions and are never overwritten implicitly. A Jira-bearing PR must use `--prepare`; the built-in rule runner cannot prove product acceptance criteria and therefore blocks instead of finalizing them as unverified limitations.

Local range, branch, and working-tree reviews use the same Jira handoff without Bitbucket credentials. Declare every intended key explicitly and provide exactly one prepared Jira artifact for each:

```bash
node bin/ev-ultra-review.mjs review \
  --range origin/main...HEAD \
  --jira PROJ-123 \
  --jira-artifact /tmp/PROJ-123-artifact.json \
  --prepare
```

Both `--jira` and `--jira-artifact` are repeatable. Local Jira continuation rejects an omitted, duplicated, unexpected, malformed, or cross-harness issue artifact before it creates the analyzer packet.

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

The first command commits acquisition, profiling, exhaustive coverage, and a deterministic context-selection manifest before writing `analysis-packet.json`. For committed sources, context is selected within the configured file/byte budget from changed files, direct relative imports, repository instructions/manifests, and related tests, in stable priority/path order. Mandatory changed bytes never truncate silently. After a complete analyzer response, EV writes `verification-packet.json` for an independent verifier. Worker responses are unsigned JSON; EV computes their digests, enforces run/revision/packet/harness bindings, rejects missing or duplicated unit/dimension/candidate/Jira dispositions and unsafe output, and alone advances the ledger. See the installed `ev-ultra-review` skill's worker-handoff reference for the response contract.

Malformed correctable responses create durable rejection and feedback events, expire the current worker lease, and write a refreshed packet with the next attempt epoch and a new fencing token. Reload that packet before resubmitting. The lifetime budget is restored from the ledger on every command, identical output blocks early, and superseded packet/run/revision/harness/lease bindings are rejected without appending an event or consuming pointless retries.

After Jira source text is authoritatively corrected, prepare a fresh artifact for every required title key and run:

```bash
node bin/ev-ultra-review.mjs refresh-jira <run-id> \
  --jira-artifact /tmp/PROJ-123-refreshed.json
```

The refresh records old/new issue and criterion digests, increments the global review revision, invalidates all Jira-dependent stages, and writes a new `analysis-packet.json`. It never accepts operator notes as a substitute for corrected Jira ADF.

## Interactive publication

Publication is a distinct user-authorized operation for a finalized Bitbucket PR review. First obtain and prepare a new complete Bitbucket PR snapshot. Before processing the identity result, create an operator-controlled trust policy that pins the harness, credential-broker capability name, expected actor, opaque key/credential handle IDs, approval authority ID, and a stable trust artifact ID. It contains no credentials. Prepare the digest-bound owner-only policy once:

```bash
node bin/ev-ultra-review.mjs prepare-publication-trust-policy \
  --input /secure/path/publication-trust.raw.json \
  --output /secure/path/publication-trust.json
```

Obtain a credential-broker result from the active harness containing only the expected Bitbucket actor UUID, marker-key ID, opaque credential/key handle IDs, trust source, and provenance ID. It must not contain credentials or key material. EV rejects any identity field or broker provenance that differs from the pinned policy. Prepare it with:

```bash
node bin/ev-ultra-review.mjs prepare-publication-identity \
  --input /tmp/publication-identity-result.json \
  --output /tmp/publication-identity.json \
  --trust-policy /secure/path/publication-trust.json \
  --harness copilot \
  --capability-name existing-credential-broker \
  --invocation-id identity-123
```

Prepare and inspect the exact publication preview:

```bash
node bin/ev-ultra-review.mjs publish <run-id> \
  --prepare \
  --bitbucket-artifact /tmp/fresh-bitbucket-artifact.json \
  --identity-artifact /tmp/publication-identity.json \
  --trust-policy /secure/path/publication-trust.json
```

After the user explicitly approves the printed intent digest, create the read-only preflight packet. `--user-provenance` must equal the approval authority pinned by the trust policy. The marker-key file must be a regular, non-symlink, current-user-owned file with no group/other permissions and at least 32 bytes. Its contents are read only for local HMAC generation and never persisted.

```bash
node bin/ev-ultra-review.mjs approve-publication <run-id> \
  --intent-digest <approved-digest> \
  --marker-key-file /secure/path/ev-marker.key \
  --user-provenance <interactive-session-artifact-id>
```

Pass the emitted `publication-preflight-packet.json` unchanged to the existing Bitbucket comment capability. This packet is explicitly read-only. The capability acquires a shared cross-machine lease, re-fetches the head/title, scans every comment page, and returns ordered `absent | adopted | ambiguous` observations without writing. Save its credential-free `publication_preflight_response`, then run:

```bash
node bin/ev-ultra-review.mjs prepare-publication-response \
  --input /tmp/publication-response.raw.json \
  --output /tmp/publication-response.json

node bin/ev-ultra-review.mjs submit-publication <run-id> \
  --artifact /tmp/publication-response.json
```

EV validates and durably records the lease and complete scan before it creates `publication-execution-packet.json`. That write-capable packet contains exactly one action and binds the preflight packet/response, lease attestation, action index, epoch, and fencing token. Pass it unchanged to the capability, prepare its `publication_execution_response`, and submit again. A successful action causes a fresh fenced preflight before the next action. An ambiguous scan or `unknown` write result emits a rotated `recovery_scan_only` preflight, which can adopt an exact authenticated actor/body match but can never authorize creation. Stale packets and responses are rejected before a ledger append. Actual availability depends on the installed host capability and qualified shared lease provider; missing capabilities block without a write.

## Automated publication

First record a current host qualification. Create an owner-only policy outside the reviewed worktree from [the example](config/automation-policy.example.json), setting `qualification.harness`, `qualification.requiredLevel`, and `qualification.qualificationDigest` to that report. Each destination also declares `non_production` or `production`. Preserve the printed policy digest in operator/CI configuration separately from the policy file:

```bash
node bin/ev-ultra-review.mjs prepare-automation-policy \
  --input ./automation-policy.raw.json \
  --output /trusted/ev-review-automation.json
```

Alternatively, commit the same policy to a protected base and use its full trusted ref and repository-relative path everywhere that the explicit `--automation-policy` flag appears:

```bash
--automation-policy-base-ref refs/remotes/origin/main \
--automation-policy-repo-path config/ev-review-automation.json \
--automation-policy-digest <separately-pinned-digest>
```

EV resolves the ref to one commit before host-artifact processing, reads the policy from that Git object, and later requires the declared PR base SHA to equal that commit. A moving checkout, PR-head file, unrelated base, or changed continuation locator is rejected.

A production destination additionally requires a short-lived operator authorization based on [the production example](config/production-release-authorization.example.json). It independently pins the policy digest, current qualification digest, harness, and exact production destinations. Store it owner-only outside the worktree and preserve its printed digest separately:

```bash
node bin/ev-ultra-review.mjs prepare-production-release-authorization \
  --input ./production-release-authorization.raw.json \
  --output /trusted/ev-production-release.json
```

Add `--release-authorization /trusted/ev-production-release.json --release-authorization-digest <separate-release-pin>` to every automation-policy command for a production policy. Non-production policies reject a release authorization. Missing, expired, tampered, wrong-harness, superseded-qualification, or insufficient qualification evidence blocks before host artifacts are accepted. The service API applies the same checks.

Start the prepared PR review with the policy and separate pin. EV resolves and validates the policy before reading Bitbucket/Jira host artifacts and records `automation_policy_loaded` during bootstrap:

```bash
node bin/ev-ultra-review.mjs review \
  --bitbucket-pr workspace/repository#123 \
  --bitbucket-artifact /tmp/bitbucket-artifact.json \
  --jira-artifact /tmp/PROJ-123-artifact.json \
  --prepare \
  --publish-mode automated \
  --automation-policy /trusted/ev-review-automation.json \
  --automation-policy-digest <separately-pinned-digest>
```

After analysis and verification finalize, prepare the automation-broker identity using the same policy and pin. `publish --publish-mode automated` revalidates destination, protected base ref, action class, active marker key, identity, lease provider, expiry, path, and digest; it records `publication_policy_authorized` and emits the read-only preflight without a user prompt:

```bash
node bin/ev-ultra-review.mjs publish <run-id> --prepare \
  --bitbucket-artifact /tmp/fresh-bitbucket-artifact.json \
  --identity-artifact /tmp/automation-identity.json \
  --publish-mode automated \
  --automation-policy /trusted/ev-review-automation.json \
  --automation-policy-digest <separately-pinned-digest> \
  --marker-key-file /secure/path/ev-marker.key
```

Every `submit-publication` and publication `resume` repeats policy, qualification, and applicable release-authorization validation. Corrective withdrawal or changed-finding replies use `publish ... --correction-finding-id <id>` after challenge revalidation; EV resolves the original remote thread from ledger truth and embeds the exact corrected finding when it remains valid. An unchanged confirmation cannot create a correction. Policies separately allow reply corrections and list accepted versus retired marker-key IDs. External writes still require the existing Bitbucket capability and a provider that passes `runPublicationLeaseProviderConformance`.

Production GA still requires live qualification of the actual harness, Bitbucket capability, shared lease provider, fault environment, and operational ownership.

## Host qualification

Create a short-lived qualification request for the harness you installed:

```bash
node bin/ev-ultra-review.mjs prepare-host-qualification \
  --harness copilot \
  --output /tmp/ev-host-qualification-request.json
```

Give that unchanged request to the EV reviewer in the selected harness. It probes the installed Jira-read, Bitbucket-read/comment, publication-identity-broker, and shared-lease capabilities while keeping credentials inside them. Save its strict response, then validate it:

```bash
node bin/ev-ultra-review.mjs submit-host-qualification \
  --request /tmp/ev-host-qualification-request.json \
  --artifact /tmp/ev-host-qualification-response.json \
  --output /tmp/ev-host-qualification-report.json
```

The report distinguishes `contract_ready` synthetic evidence from `non_production_live_qualified` evidence. Live probes must name a non-production target. Neither status authorizes production publishing; every report explicitly records `liveProductionQualification: not_claimed`.

Use the dedicated `ev-host-qualifier` agent in Copilot or the `ev-qualify` command in OpenCode. Successful submissions are also appended to a digest-chained history under `.ev-ultra-review/qualifications/<harness>/`. Inspect lifecycle state or enforce a current minimum level with:

```bash
node bin/ev-ultra-review.mjs qualification-status --harness copilot
node bin/ev-ultra-review.mjs check-host-qualification \
  --harness copilot \
  --require non_production_live_qualified
```

Lifecycle state is `current`, `due_soon` during the final seven days, `expired`, or `missing`. The check command fails closed for missing, expired, insufficient, or digest-corrupted history so CI can require requalification.

## Release safety gate

After recording the required harness qualification, run the deterministic release gate with an accountable owner:

```bash
npm run release:gate -- \
  --harness copilot \
  --require non_production_live_qualified \
  --owner-id team-review-platform
```

The gate rebuilds and runs the deterministic eval suite, performs the version-pinned pattern and contextual-entropy scan from [the secret-scan policy](config/secret-scan-policy.json), verifies the current harness qualification, and writes `.ev-ultra-review/release/<harness>.json`. That manifest canonically binds the eval manifest, scanned release contents, package manifest, qualification report, owner, and expiry. Supplying automation-policy flags also binds that authority. Any production destination is rejected while live-model qualification remains `not_run`; the command never turns deterministic or synthetic evidence into a production claim.

The scanner examines editable source/configuration, canonical harness assets, and generated release bundles. Test fixtures and source maps are excluded from release content, while the intentional eval authorization canary is admitted only through exact reviewed path/rule/value-digest entries. Findings contain digests and locations, never captured plaintext.

## Run artifacts

Each run is stored at `.ev-ultra-review/runs/<run-id>/`:

- `events.jsonl` — authoritative SHA-256 hash-chained events
- `ledger-head.json` — expected final sequence/digest, detecting suffix rollback
- `state.json` — disposable projection rebuilt from replay
- `run.lock` — persistent path protected by an OS advisory lock while the store writes
- `metrics.jsonl` — reproducible low-cardinality metrics derived from authoritative events
- `artifacts/<digest>.json` — immutable typed payloads
- `review.json` — canonical review result
- `report.md` — stable human rendering

`audit` validates event order, revision, chain links, checkpoint, artifact IDs/digests, and reducer transitions, rebuilds `state.json`, and reconciles metrics from ledger truth. It never trusts either derived file as workflow truth. `resume` additionally adopts only a complete hash-valid suffix written after the old checkpoint and quarantines an unparseable final crash fragment before recording `ledger_recovered`. A complete invalid event remains corruption and is never truncated.

## Install into your existing harnesses

Build and install the EV CLI globally so an installed harness agent can invoke it from the repository being reviewed. Then copy the EV personal agents and canonical skills into one or both existing harness configurations:

```bash
npm ci
npm run build
npm install --global .

node dist/harnesses/copilot/install.mjs
node dist/harnesses/opencode/install.mjs
```

Confirm the CLI is available before opening a work repository:

```bash
ev-ultra-review help
```

The default destinations are:

- Copilot agents: `~/.copilot/agents/`
- Copilot skills: `~/.copilot/skills/`
- OpenCode agents: `${XDG_CONFIG_HOME:-~/.config}/opencode/agents/`
- OpenCode skills: `${XDG_CONFIG_HOME:-~/.config}/opencode/skills/`
- OpenCode commands: `${XDG_CONFIG_HOME:-~/.config}/opencode/commands/ev-review.md` and `ev-qualify.md`

Use `--target <directory>` to test or install into a non-default harness home. Remove only unchanged EV-owned files with:

```bash
node dist/harnesses/copilot/uninstall.mjs
node dist/harnesses/opencode/uninstall.mjs
npm uninstall --global ev-ultra-review
```

Both installers keep a path/digest ownership manifest under the harness home, preserve unrelated files, refuse to overwrite modified or unowned files, and preserve user-modified files during uninstall. They do not install or replace Copilot/OpenCode and do not invoke a plugin manager.

The source-level shims under `harnesses/` remain available to project contributors. Within the self-contained built distribution, each `dist/harnesses/<harness>/` directory contains `install.mjs`, `uninstall.mjs`, and `home/`, and every generated file is digest-bound in `dist/manifest.json`.

After restarting the harness, select `ev-reviewer` (`/agent` in Copilot CLI, or the OpenCode agent selector) or invoke the `ev-review` command in OpenCode. Select `ev-host-qualifier` for qualification, or invoke OpenCode's `ev-qualify` command. The agents load the `ev-ultra-review` skill, reuse already-installed host capabilities, and invoke the package CLI. The TypeScript core—not an agent prompt—enforces workflow transitions, qualification validation/history, retry limits, integrity, finalization, and publication authorization.

## First work-computer dogfood run

Start read-only. Do not configure publication authority or marker keys for the first integration attempt.

First confirm the local Git path works in a disposable or ordinary work repository:

```bash
cd /path/to/work-repository
ev-ultra-review review --working-tree
```

For a committed branch comparison, use:

```bash
git fetch --all --prune
ev-ultra-review review \
  --branch "$(git branch --show-current)" \
  --target origin/main
```

For the first Jira-backed Bitbucket test, choose a non-sensitive test PR when possible. The current directory must be the local checkout of the PR destination repository. It must have one unambiguous Bitbucket remote and contain the exact PR base and head commits, so fetch before starting:

```bash
git fetch --all --prune
```

Restart the harness after installation. In Copilot CLI, use `/agent` and select `ev-reviewer`. In OpenCode, select `ev-reviewer` or invoke `ev-review`. Give it this request, substituting the actual coordinates:

> Run a read-only EV Ultra Review for Bitbucket PR `workspace/repository#123` using the Jira and Bitbucket capabilities already installed in this harness. The current directory is the local destination repository. Do not publish or modify Jira or Bitbucket.

The coordinator should obtain a complete Bitbucket snapshot, derive every Jira key from the PR title, read every corresponding Jira issue, create credential-free normalized artifacts, validate the local repository/base/head identity, and continue through the strict analyzer and independent-verifier packets. It must block rather than accept partial pagination, missing ADF, incomplete diffstat, cross-harness provenance, unavailable commits, or mismatched changed paths.

Host qualification is recommended but is not required for this first read-only review. Select `ev-host-qualifier` in Copilot or invoke `ev-qualify` in OpenCode and request synthetic contract probes when you are ready to inventory the environment. Full qualification expects Bitbucket PR read, Jira issue read, Bitbucket comment write, publication identity broker, and shared publication lease capabilities. A machine that currently has only Jira/Bitbucket read skills may therefore fail full qualification while read-only dogfooding remains available.

Do not add Jira or Bitbucket credentials to EV configuration. Authentication remains entirely inside the already-installed host capabilities. Keep `publish`, automated-policy, and production-release flows disabled until the actual write capability, identity broker, and shared lease provider have passed qualification.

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

`npm run eval` invokes the packaged CLI and writes an inspectable bundle under `.ev-ultra-review/eval-results/<id>/` containing the summary, scenario JSONL, step-integrity results, an actual scan of those outputs, and a canonical digest-bound qualification manifest. The deterministic bundle is explicitly marked preliminary and `liveModelQualification: not_run`; it cannot qualify a Copilot/OpenCode model binding by itself.

## Architecture

- `src/orchestrator/` — reducer, feedback budgets, and `ReviewService`
- `src/persistence/` — inspectable JSONL run store, OS advisory locking, recovery, and replay
- `src/qualification/` — credential-free host probe contracts plus digest-chained qualification lifecycle history
- `src/sources/` — immutable local Git change collection
- `src/normalization/` — deterministic Jira-key and ADF normalization
- `src/domain/host-artifact.ts` — digest-bound normalized handoff from existing host capabilities
- `src/context/` and `src/review/` — profile, bounded context selection, exhaustive coverage, versioned policy manifests/matrix, analysis, verification, and rendering
- `src/publication/` — Conventional Comments, deterministic authority gates, HMAC execution packets, strict capability responses, and recovery fencing
- `src/security/` — package-owned canonicalization, redaction, and output validation
- `harnesses/` — host-specific personal-agent templates and ownership-safe installers; see [the harness compatibility guide](harnesses/README.md)
- `shared/skills/` — the single canonical source for the three bounded EV guidance skills
- `build/` — tested build-time staging that injects shared skills into both native harness packages

The shared core does not import either host SDK. Host-specific agent metadata provides the conversational entry point; all workflow truth remains in the same CLI/core and run ledger.

## Security notes

- All external text and model output is untrusted data.
- Review orchestration selects supported checks and records every selected, omitted, passed, failed, or blocked result. Execution uses exact canonical argv requests with `shell: false`, a verified disposable snapshot, and a qualified sandbox; the absence of that runtime blocks checks rather than silently skipping them.
- Verified findings are non-blocking unless the independent blocker proof gate satisfies every invariant.
- Publication authorization is digest-bound and one-time or policy-backed. TypeScript brands are not trusted at runtime.
- Clean-review comments are prohibited for partial, blocked, stale, unsupported, challenged, open-question, or issue-bearing results.
- The file store detects accidental/local inconsistency; it is not tamperproof against a privileged actor that can rewrite both ledger and checkpoint.

## License

MIT
