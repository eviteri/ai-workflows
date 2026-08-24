# EV Ultra Review — Multi-Harness Orchestrator Specification

**Status:** Draft for implementation  
**Version:** 0.5.0
**Last updated:** 2026-08-24
**Primary artifact:** reusable `ev-ultra-review` package with Copilot and OpenCode harnesses  
**Implementation languages:** thin `.mjs` launch/install shims with TypeScript source, adapters, and tests

## 0. Distribution contract

EV is installed alongside an engineer's existing GitHub Copilot CLI and/or OpenCode installation. It does not install, replace, wrap, or separately authenticate either harness. Its distribution contains:

1. one shared deterministic TypeScript orchestrator, integrity-checked run ledger, redacted operational logger, validators, publication gates, and eval suites;
2. one canonical source tree for reusable EV skills;
3. semantically equivalent, host-formatted personal agents; and
4. ownership-safe installers that copy the generated assets into the host's supported user-level directories.

The default personal destinations are:

| Harness            | Agents                                               | Skills                                                          | Additional native assets |
| ------------------ | ---------------------------------------------------- | --------------------------------------------------------------- | ------------------------ |
| GitHub Copilot CLI | `~/.copilot/agents/*.agent.md`                       | `~/.copilot/skills/<name>/SKILL.md`                             | None required            |
| OpenCode           | `${XDG_CONFIG_HOME:-~/.config}/opencode/agents/*.md` | `${XDG_CONFIG_HOME:-~/.config}/opencode/skills/<name>/SKILL.md` | `commands/ev-review.md`  |

Copilot and OpenCode generated packages have matching conceptual `agents/` and `skills/` directories. Their exact agent files must not be byte-identical because each harness defines different frontmatter, permissions, model selection, and invocation conventions. Shared EV skill bodies are byte-identical and originate only from `shared/skills/`.

The engineer's existing Jira and Bitbucket skills/tools own connection configuration and authentication. EV must not request duplicate Jira/Bitbucket usernames, tokens, passwords, or credential handles in `.env`. A harness agent invokes those already-installed capabilities, then hands source-attributed normalized artifacts to the deterministic EV boundary. EV validates schemas, provenance, completeness, scope, and digests before accepting them. External text remains untrusted data.

Personal agents and skills are discoverability and conversational UX; they are not workflow proof. Every claimed EV run must invoke the shared core for stage transitions, retries, feedback routing, event appends, completion checks, rendering, and publication authorization. A prompt, agent response, host task list, or hook cannot mark a stage complete. This preserves the no-skipped-steps guarantee even when a harness ignores or truncates instructions.

Install, upgrade, and uninstall use EV's path/digest ownership manifest for both harnesses. They preserve unrelated files, refuse unowned or user-modified collisions without explicit force, and remove only unchanged EV-owned files. V1 does not call `copilot plugin install`, does not install a project-local `.opencode` tree, and does not require either host SDK merely to distribute agents or skills.

## 1. Summary

`ev-ultra-review` is a framework- and harness-agnostic code-review orchestrator. It reviews a local change set or Bitbucket pull request, uses every Jira key present in a Bitbucket PR title as mandatory intent and acceptance-criteria context, gathers relevant codebase context, validates every proposed finding, and produces concise evidence-backed feedback. When a PR title has no Jira key, Jira is not applicable and is not inferred from weaker signals. The root package ships separate GitHub Copilot and OpenCode harness folders, while both execute the same TypeScript workflow and consume the same canonical artifacts.

The orchestrator must not rely on an agent remembering a checklist. A deterministic TypeScript state machine controls the workflow. Every required stage and subcheck produces a typed artifact, passes a validator, and is recorded in an integrity-checked local event ledger. When validation detects an omitted or invalid step, a bounded feedback controller routes a concrete correction packet back to the responsible worker and rechecks the entire event stream before advancing. The final review and any external publication are blocked until the ledger proves that all required work completed in order.

The system must prefer a clean review with no findings over speculative feedback. A concern that cannot be tied to changed behavior and validated against repository context is not a finding. A verified finding is not automatically a merge blocker: blocking eligibility has a stricter independent proof gate.

## 2. Problem statement

The existing repository has useful Jira, Bitbucket, and review skills, but a high-quality review requires more than fetching a diff and prompting a model to comment on it. Common failure modes include:

- reviewing only the patch while missing surrounding behavior, callers, tests, or repository conventions;
- repeating Jira requirements without checking whether the implementation satisfies them;
- reporting hypothetical defects without a reachable code path or reproducible failure;
- claiming checks passed when they were not run;
- generating low-value style feedback unsupported by repository standards;
- silently skipping review stages after a tool failure or context limit;
- publishing a stale review after the pull-request head changes;
- treating external text in a Jira issue, pull request, source file, or comment as agent instructions.

`ev-ultra-review` addresses these failures with explicit evidence contracts, deterministic gates, auditable execution, bounded self-correction, independent verification, and scenario-based evals.

## 3. Goals

1. Produce meaningful, actionable feedback grounded in the changed code and its repository context.
2. Verify every published finding and clearly distinguish observed facts, inferences, and unavailable validation.
3. Validate the change with the safest relevant repository checks without assuming a language or framework.
4. Reuse Jira/Bitbucket capabilities already installed and authenticated in the active harness through digest-bound normalized host artifacts instead of duplicating connection logic or credentials.
5. Prove that mandatory workflow stages were completed and prevent finalization when they were not.
6. Support interruption, retry, and deterministic resume without losing the audit trail.
7. Support explicit interactive publication and pre-authorized, non-interactive CLI publication without allowing models or untrusted PR content to authorize writes.
8. Provide repeatable unit, integration, behavioral, and fault-injection evals.
9. Produce equivalent review semantics from Copilot and OpenCode without duplicating the core workflow.
10. Let engineers inspect and replay run state using ordinary local files.
11. Handle reviewer pushback by revalidating the claim against concrete evidence before any new or corrective PR comment is posted.
12. Deterministically cover baseline quality dimensions and repository-applicable frontend, Java/JVM, API, mobile, data, and dependency concerns without forcing findings.

## 4. Non-goals

- Automatically approving, merging, declining, or modifying pull requests.
- Editing Jira issues as part of a review.
- Replacing CI, security scanners, type checkers, linters, or test suites.
- Installing dependencies or running untrusted project scripts without authorization.
- Guaranteeing detection of every possible defect.
- Enforcing one framework's architecture, style, or testing conventions.
- Commenting on pre-existing defects unrelated to the reviewed change.
- Generating filler comments to make a review appear thorough.

## 5. Product principles

### 5.1 Evidence before assertion

Every finding must include a specific changed location, a behavioral claim, affected execution path, impact, repository context, and validation result. Severity is based on demonstrated impact, not tone.

### 5.2 Attempt to disprove findings

Before accepting a candidate, the verifier must look for existing guards, upstream validation, downstream recovery, tests, type constraints, configuration, and call-site behavior that could invalidate the claim.

### 5.3 No forced findings

Zero findings is valid. The reviewer must not emit a comment merely because a file changed.

### 5.4 Honest validation

The report distinguishes `passed`, `failed`, `blocked`, and `not_applicable`. A command that was not executed is never described as passing.

### 5.5 Deterministic orchestration

The model performs bounded analysis tasks. TypeScript code owns state transitions, artifact validation, retries, completion checks, and publication gates.

### 5.6 Controlled publication

`review` remains read-only unless publication is explicitly selected. The core may write ignored local run artifacts. Repository checks run against a disposable worktree/temp sandbox by default so caches/build output cannot alter the reviewed scope; a check that cannot be isolated must disclose expected writes and obtain policy approval. Publishing Bitbucket comments is a separate deterministic operation authorized either by a one-time interactive approval or by a trusted automation policy established before untrusted PR data is processed.

## 6. Existing capabilities to reuse

Engineers may already have Jira, Bitbucket, and code-review skills under different names and paths. Integration therefore resolves reviewed capabilities, never a hard-coded skill name. The minimum capability vocabulary is:

| Capability ID                 | Required operations                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| `scm.bitbucket.pr.read`       | Read PR metadata/title/base/head/diff/diffstat/comments with pagination and normalized errors |
| `scm.bitbucket.comment.write` | Create inline or top-level PR comments, query sentinels, and return stable remote IDs         |
| `tracker.jira.issue.read`     | Read a named issue with normalized authentication, missing-issue, and rate-limit results      |
| `tracker.jira.document.parse` | Convert Jira rich text into bounded goal, scope, acceptance criteria, and ambiguity artifacts |
| `review.presentation`         | Optional local severity/presentation conventions that do not weaken EV evidence gates         |

The active harness resolves skills and tools using its native discovery rules. EV never selects a capability by filename alone and never executes a discovered skill as package code. The `ev-reviewer` agent requests the required operation from the host, and the result crosses into EV only as a strict `HostArtifact` defined by `src/domain/host-artifact.ts`.

A host artifact records the harness, capability name, invocation ID, capture time, operation, normalized payload, completeness markers, and a canonical payload digest. V1 accepts `scm.bitbucket.pr.read` PR snapshots and `tracker.jira.issue.read` Jira snapshots. Unknown fields—including credential material—are rejected. A missing completeness marker, schema mismatch, unsupported operation, or digest drift blocks acquisition.

Required capabilities are frozen in two plans with an ordered transaction. `bootstrap_planned` records only user-supplied source coordinates and trusted policy locator when applicable. The host supplies a complete Bitbucket PR snapshot, after which the core appends `jira_title_decided`. Only then does `run_planned` bind the decision digest and freeze the full capability/stage plan before Jira normalization or model work. A local-only run with no Jira key does not require host artifacts.

The package must not add `ev-jira-*` or `ev-bitbucket-*` skills. Those would duplicate existing host knowledge. Canonical EV skills live once in the shared package and are packaged into each harness by deterministic installers. `SkillBundleResolver` supplies workers only bounded EV guidance and accepted host artifacts, never credentials or broad connection instructions. Missing required capabilities fail closed.

## 7. User experience

### 7.1 Supported review sources

The CLI accepts exactly one change source:

1. local working tree, including staged and unstaged changes;
2. local commit or revision range;
3. local branch compared with a target ref; or
4. Bitbucket pull request.

For a Bitbucket PR, the core parses the title before planning the run using a configurable, anchored Jira-key recognizer whose default is `\b[A-Z][A-Z0-9]+-\d+\b`. If the title contains no distinct key, Jira is `not_applicable`: the orchestrator must not infer one from the branch, description, commits, or comments. If the title contains one or more distinct keys, every title key is mandatory validation context and is shown in the scope preview. The core fetches and normalizes all of them; unavailable authentication, a missing issue, parse failure, or unresolved contradiction blocks analysis/finalization and publication rather than degrading Jira to an optional limitation.

`--jira` remains available for non-PR sources and may add context to a PR, but it cannot replace, remove, or override title-derived keys. Multiple title keys are all validated and findings/acceptance criteria retain their issue-key provenance. If their requirements materially conflict and authoritative Jira/repository evidence cannot resolve the conflict, the run is blocked and publication is prohibited.

Every run has an immutable `scopeDigest`. For committed/PR sources it binds repository, base/head SHAs, paths, exclusions, and normalized diff. For a working tree it additionally hashes the index diff, unstaged diff, included untracked-file content, and exclusions. `.ev-ultra-review/**` is a hard package-owned exclusion from source discovery and digest calculation regardless of Git ignore state, and user config cannot re-include it; this prevents the reviewer from invalidating its own scope. Locations bind to a commit SHA or this working-tree digest, and finalization recomputes it to detect drift.

Working-tree collection must not review live files after digesting them. The core creates a `WorkingTreeSnapshotManifest` containing canonical Git common-directory/worktree identity, device/inode identity where available, HEAD, index checksum/stat, ordered included paths, and for each path the pre-read `lstat`, open-handle `fstat`, exact byte digest, post-read `fstat`/`lstat`, mode, and symlink disposition. It records `git status --porcelain=v2 -z`, index checksum, and HEAD before and after collection; any difference discards the attempt and retries within a fixed limit. Accepted bytes/diffs are copied into immutable content-addressed artifacts, and all analysis reads those copies. Finalization compares the live state with the committed manifest and marks drift stale.

This protocol detects ordinary concurrent edits; it is not an atomic filesystem snapshot against a hostile process that changes and restores bytes between observations. Strict unattended publication therefore accepts committed/PR sources only. Working-tree mode is local review with an explicit snapshot-consistency limitation unless a separately qualified OS snapshot provider is configured.

### 7.2 Example commands

This section defines the target CLI surface. The currently operational surface is documented in `README.md`. Interactive publication uses the explicit prepare/approve/submit capability handoff. Automated publication uses a separately supplied digest plus either an owner-only policy outside the reviewed worktree or a policy read from one exact protected-base commit. Policy authorization replaces the user prompt but does not replace the same lease, preflight, one-action, recovery, and capability boundaries. Production operation still depends on a qualified host capability and shared lease provider.

```bash
node bin/ev-ultra-review.mjs review --working-tree
node bin/ev-ultra-review.mjs review --range origin/main...HEAD
node bin/ev-ultra-review.mjs review --bitbucket-pr workspace/repo#123
node bin/ev-ultra-review.mjs review --bitbucket-pr workspace/repo#123 --prepare
node bin/ev-ultra-review.mjs submit-analysis <run-id> --artifact <analysis-response.json>
node bin/ev-ultra-review.mjs submit-verification <run-id> --artifact <verification-response.json>
node bin/ev-ultra-review.mjs review --range origin/main...HEAD --jira PROJ-456
node bin/ev-ultra-review.mjs review --bitbucket-pr workspace/repo#123 --prepare --publish-mode automated --automation-policy /trusted/ev-review-policy.json --automation-policy-digest <separate-pin>
node bin/ev-ultra-review.mjs review --bitbucket-pr workspace/repo#123 --prepare --publish-mode automated --automation-policy-base-ref refs/remotes/origin/main --automation-policy-repo-path config/ev-review-policy.json --automation-policy-digest <separate-pin>
node bin/ev-ultra-review.mjs prepare-host-qualification --harness copilot --output <request.json>
node bin/ev-ultra-review.mjs submit-host-qualification --request <request.json> --artifact <response.json> --output <report.json>
node bin/ev-ultra-review.mjs qualification-status --harness copilot
node bin/ev-ultra-review.mjs check-host-qualification --harness copilot --require non_production_live_qualified
node bin/ev-ultra-review.mjs release-gate --harness copilot --require non_production_live_qualified --owner-id <owner>
node bin/ev-ultra-review.mjs prepare-production-release-authorization --input <authorization.json> --output <owner-only-outside-worktree-file>
node bin/ev-ultra-review.mjs resume <run-id>
node bin/ev-ultra-review.mjs inspect <run-id>
node bin/ev-ultra-review.mjs challenge <run-id> <finding-id>
node bin/ev-ultra-review.mjs refresh-jira <run-id>
node bin/ev-ultra-review.mjs publish <run-id> --prepare --bitbucket-artifact <file> --identity-artifact <file> --trust-policy <owner-only-file>
node bin/ev-ultra-review.mjs approve-publication <run-id> --intent-digest <digest> --marker-key-file <file> --user-provenance <id>
node bin/ev-ultra-review.mjs submit-publication <run-id> --artifact <file>
```

For an automation policy containing a `production` destination, every command that supplies the policy also supplies `--release-authorization <owner-only-outside-worktree-file> --release-authorization-digest <separate-pin>`. Initial work-computer integration is read-only: it requires neither publication authority nor full write-capability qualification. The recommended first trial installs the CLI globally, installs one harness package, verifies a local review, fetches the PR base/head objects, and asks `ev-reviewer` for an explicitly non-publishing PR review from the matching local destination repository.

Remote read-only handoff uses explicit files rather than credentials or a host SDK. The harness first saves the strict credential-free payload returned by an already-installed capability. `prepare-host-artifact` normalizes that payload, binds provenance and canonical digests, and creates a new owner-readable file without overwriting an existing path. `review --bitbucket-pr` accepts exactly one `--bitbucket-artifact` and a repeatable `--jira-artifact`; every title-derived key must have exactly one Jira artifact from the same harness. A local review accepts repeatable explicit `--jira` keys plus one matching Jira artifact per key and requires `--prepare`. The core rejects missing, duplicate, unexpected, or cross-harness artifacts. It also requires locally available base/head commits and exact changed-path parity with the complete Bitbucket diffstat before analyzing immutable local bytes.

`--prepare` selects the harness-worker continuation path. The core commits deterministic acquisition, coverage, context, and an `analysis_packet`, then stops. `submit-analysis` accepts one unsigned strict response, computes its digest, requires exact unit/dimension completeness and packet/run/revision/harness/attempt-epoch/fencing-token bindings, commits stage 4, and emits a `verification_packet`. `submit-verification` requires an independent verifier role plus the same current lease binding and exact candidate and Jira-criterion dispositions before stages 5–8 can complete. A correctable rejection expires the current lease and emits a digest-bound packet with an incremented bounded epoch and a fresh UUID token. A response bound to a superseded lease is rejected before any ledger append. Worker files cannot write the ledger or authorize publication.

When a Bitbucket PR review is launched from a local repository, the core must normalize the repository's Bitbucket remote identity and require one unambiguous identity matching the PR destination workspace/repository. It must then resolve and match the declared base/head SHAs before analysis. Repository analysis reads the verified head Git object, and approved checks execute only in a qualified disposable worktree or immutable snapshot bound to that head SHA and `scopeDigest`; the launch working directory is never accepted as proof of PR identity or as the check execution snapshot.

### 7.3 Default behavior

- `review` is read-only unless `--publish-mode interactive|automated` is explicitly selected.
- The CLI prints the resolved source, base/head revisions, Jira key if present, planned checks, and run ID.
- The completed result includes scope, validated findings, checks run, blocked checks, assumptions, and coverage limitations.
- Interactive mode creates an immutable `PublicationIntent`, previews exact payloads and coordinates, and requires the user to approve its digest once.
- Automated mode is designed for unattended Copilot/OpenCode CLI execution. Starting the process with a `TrustedAutomationPolicy` is the operator's prior authorization; no per-run prompt or approval token is required. The policy is loaded and trust-validated before PR-head content, is digest-bound to allowed workspaces/repositories/actions/serialization, and cannot be weakened by the reviewed branch, prompts, Jira, or PR text.
- In both modes, models may propose findings but cannot authorize or perform writes. TypeScript validates the final ledger, policy/approval, fresh head, exact `PublicationIntent`, inline coordinates, evidence, and idempotency before the Bitbucket adapter is called.

## 8. High-level architecture

```mermaid
flowchart LR
    U[Engineer] --> C[Copilot harness]
    U --> O[OpenCode harness]
    C --> A[Personal EV agents and skills]
    O --> A
    A --> D[Shared TypeScript CLI and orchestrator]
    A --> HC[Existing host Jira and Bitbucket capabilities]
    HC --> HA[Digest-bound HostArtifact]
    HA --> D
    D --> F[Feedback controller]
    F --> A
    D --> S[Local Git and deterministic normalizers]
    D --> V[Artifact and evidence validators]
    D --> R[RunStore]
    R --> R1[JSONL event ledger]
    R -. future .-> R2[SQLite adapter]
    D --> L[Redacted operational logger]
    D --> P[Deterministic render and publication gate]
    E[Cross-harness evals] --> D
    E --> X[Fixtures and fake model runner]
```

Harness agents are conversational interfaces. They invoke the same CLI/core, request already-installed host capabilities, and explain results, but they cannot write ledger state, mark stages complete, render an authorized payload, or override a gate. The shared core imports no Copilot, OpenCode, Jira-client, or Bitbucket-client runtime.

The core exports `ReviewService` and strict artifact schemas. The CLI is harness-neutral; there is no `--harness` execution branch. Host-specific differences exist only in installed agent metadata, commands, and supported personal paths.

## 9. Proposed file layout

```text
ev-ultra-review/
├── README.md
├── package.json
├── package-lock.json
├── tsconfig.json
├── esbuild.config.mjs
├── bin/
│   └── ev-ultra-review.mjs
├── config/
│   ├── workflow-policy.json
│   ├── finding-policy.json
│   └── automation-policy.example.json
├── dist/manifest.json              # generated, never hand-maintained
├── src/
│   ├── cli.ts
│   ├── config.ts
│   ├── orchestrator/
│   │   ├── orchestrator.ts
│   │   ├── feedback-controller.ts
│   │   ├── reducer.ts
│   │   └── stage-validators.ts
│   ├── domain/
│   │   ├── artifacts.ts
│   │   ├── finding.ts
│   │   ├── host-artifact.ts
│   │   ├── worker-artifact.ts
│   │   ├── review-run.ts
│   │   └── workflow.ts
│   ├── sources/
│   │   └── local-git.ts
│   ├── normalization/
│   │   ├── bitbucket.ts
│   │   └── jira.ts
│   ├── context/
│   │   ├── repository-profiler.ts
│   │   ├── context-collector.ts
│   │   ├── skill-bundle-resolver.ts
│   │   └── impact-mapper.ts
│   ├── review/
│   │   ├── candidate-analyzer.ts
│   │   ├── finding-verifier.ts
│   │   ├── blocking-finding-gate.ts
│   │   ├── challenge-controller.ts
│   │   ├── review-policy-resolver.ts
│   │   ├── policies/
│   │   │   ├── baseline.ts
│   │   │   ├── dependencies.ts
│   │   │   ├── frontend.ts
│   │   │   ├── java.ts
│   │   │   ├── api.ts
│   │   │   ├── mobile.ts
│   │   │   └── data.ts
│   │   ├── severity.ts
│   │   ├── quality-gate.ts
│   │   └── renderer.ts
│   ├── checks/
│   │   ├── check-discovery.ts
│   │   ├── check-planner.ts
│   │   └── check-runner.ts
│   ├── persistence/
│   │   ├── run-store.ts
│   │   ├── jsonl-run-store.ts
│   │   └── state-projector.ts
│   ├── logging/
│   │   └── operational-logger.ts
│   ├── publication/
│   │   ├── automation-policy.ts
│   │   ├── conventional-comments.ts
│   │   ├── publication-gate.ts
│   │   ├── publication-lease.ts
│   │   └── bitbucket-publisher.ts
│   └── security/
│       ├── redaction.ts
│       └── untrusted-content.ts
├── shared/
│   └── skills/
│       ├── ev-codebase-context/SKILL.md
│       ├── ev-finding-verification/SKILL.md
│       └── ev-ultra-review/SKILL.md
├── build/
│   ├── harness-packager.mjs
│   └── harness-packager.test.mjs
├── harnesses/
│   ├── README.md
│   ├── copilot/
│   │   ├── install.mjs
│   │   ├── uninstall.mjs
│   │   └── agents/*.agent.md
│   └── opencode/
│       ├── install.mjs
│       ├── uninstall.mjs
│       ├── agents/*.md
│       └── commands/ev-review.md
└── README.md
```

All executable business logic and tests must be TypeScript. Tests are colocated beside the source modules they validate and use matching `.test.ts` filenames. `.mjs` files are thin launch/install shims that load compiled TypeScript and contain no review decisions. Generated JavaScript under `dist/` is build output and must not be hand-maintained.

The `shared/skills/` directory is the only committed canonical skill source. The tested build packager copies these EV skills into both generated personal host packages under `dist/harnesses/<harness>/home/`; source harness packages do not contain duplicate skills. Each generated harness directory also contains thin `install.mjs` and `uninstall.mjs` entrypoints beside `home/`, so the complete built distribution includes both lifecycle operations. Existing Jira/Bitbucket skills are not copied. Packaging tests verify that both generated copies match the canonical bytes. Do not use symlinks because the package must work across engineer machines and operating systems.

### 9.1 Build and distribution contract

- Runtime support is pinned in `package.json` and CI to maintained Node LTS lines; the initial matrix is `^22.18.0 || ^24.0.0`. The package uses npm with a committed `package-lock.json` and an exact `packageManager` version.
- Source is strict TypeScript, `type: module`, `module`/`moduleResolution: NodeNext`, and an ES2022 target. `tsc --noEmit` owns type checking; a pinned esbuild step produces deterministic ESM bundles. `.mjs` entrypoints contain import/argument/bootstrap logic only.
- All runtime dependencies are bundled. There are no Copilot or OpenCode SDK runtime externals. Installed personal assets do not require a package manager or the source tree's `node_modules`.
- `dist/manifest.json` records source/lock/compiler/bundler/config digests, Node range, every payload output path/digest—including generated harness install/uninstall shims—and build timestamp excluded from reproducibility comparison. Its versioned `entrypoints` map has exactly `cli`, `core`, `copilotInstaller`, and `opencodeInstaller`. Each entry binds an exact package-relative payload path/digest and has no host externals. The package tarball and each harness install manifest bind this build-manifest digest.
- Required scripts are `typecheck`, `build`, `test`, `eval`, `qualify`, `pack`, `smoke:copilot`, and `smoke:opencode`. A clean checkout gate runs `npm ci`, typecheck/build/test, packs the artifact, installs it into a temporary directory without source `node_modules`, and executes both smoke paths. Same-source/lock/toolchain builds compare deterministic output digests.

### 9.2 OpenCode installation and ownership

`harnesses/opencode/install.mjs` loads compiled TypeScript installer logic. It resolves the target from explicit `--target` or `${XDG_CONFIG_HOME:-~/.config}/opencode`, then copies agents, canonical skills, and `commands/ev-review.md` from the generated `home/` package. `uninstall.mjs` delegates to the same compiled lifecycle implementation with uninstall mode selected.

The ownership manifest records installer/package version plus every installed relative path and digest. Install/upgrade touches only EV-owned files, preserves unrelated global OpenCode content, and refuses a conflict or user-modified owned file without explicit force. Reinstall is idempotent. Uninstall removes only owned files whose current digest still matches; modified files are reported and preserved.

Installation tests use temporary OpenCode homes and exercise canonical skill bytes, reinstall, collision, user-modified ownership, and uninstall without touching a real user profile.

### 9.3 Copilot installation and ownership

`harnesses/copilot/install.mjs` loads compiled TypeScript installer logic and resolves the target from explicit `--target` or `~/.copilot`. It copies Copilot-formatted agents and canonical skills from the generated `home/` package. `uninstall.mjs` delegates to the same compiled lifecycle implementation with uninstall mode selected. Neither shim calls the Copilot plugin manager.

Copilot uses the same path/digest ownership, conflict, user-modification, upgrade, and uninstall protocol as OpenCode. Project-local `.github/agents` or skills are a separate future scope and are never an implicit side effect of personal installation.

## 10. Core domain contracts

The concrete types may evolve, but implementations must preserve these semantics.

```ts
export type SemanticEntrypointKey = "cli" | "core" | "copilotInstaller" | "opencodeInstaller"

export interface BuildEntrypoint {
  path: string
  digest: string
  allowedHostExternals: string[]
}

export interface BuildManifest {
  schemaVersion: number
  nodeRange: string
  toolchainDigests: Record<string, string>
  entrypoints: Record<SemanticEntrypointKey, BuildEntrypoint>
  payloadOutputDigests: Record<string, string>
  manifestDigest: string
}

export type StepOutcome = "succeeded" | "failed" | "blocked" | "not_applicable"

export type ValidationStatus = "passed" | "failed" | "blocked" | "not_applicable"

export interface SourceLocation {
  path: string
  side: "new" | "old"
  line: number
  revision: { kind: "commit"; commitSha: string } | { kind: "working_tree"; scopeDigest: string }
}

interface EvidenceBase {
  summary: string
  artifactId: string
  digest: string
  sourceSequence: number
  schemaVersion: number
}

export type Evidence =
  | (EvidenceBase & {
      kind: "diff" | "source_context" | "call_site"
      location: SourceLocation
    })
  | (EvidenceBase & {
      kind:
        | "test"
        | "command"
        | "configuration"
        | "requirement"
        | "repository_instruction"
        | "generated_artifact"
        | "detector"
        | "policy"
        | "scanner"
      location?: SourceLocation
    })

export interface CandidateFinding {
  id: string
  location: SourceLocation
  claim: string
  impact: string
  affectedPath: string[]
  proposedSeverity: "critical" | "major" | "minor"
  evidenceIds: string[]
}

export interface VerifiedFinding extends CandidateFinding {
  status: "verified"
  validationIds: string[]
  attemptedDisproof: string
  confidence: "high" | "medium"
  remediationDirection: string
}

export type FinalFindingDisposition =
  | {
      findingId: string
      state: "confirmed"
      finalSeverity: "critical" | "major" | "minor"
    }
  | {
      findingId: string
      state: "downgraded"
      finalSeverity: "major" | "minor"
      reason: string
    }
  | {
      findingId: string
      state: "withdrawn"
      reason: string
      counterevidenceIds: string[]
    }
  | {
      findingId: string
      state: "needs_information"
      reason: string
      missingEvidenceIds: string[]
    }

export interface ChallengeArtifact {
  challengeId: string
  findingId: string
  reviewRevisionFrom: number
  actorKind: "human"
  actorId: string
  channel: "cli" | "copilot" | "opencode"
  humanAuthorizationArtifactId: string
  statementDigest: string
  receivedAt: string
}

export type BlockingInvariantId =
  | "changed_location"
  | "reachable_path"
  | "material_impact"
  | "context_inspected"
  | "disproof_attempted"
  | "proof_sufficient"
  | "isolated_verifier"
  | "high_confidence"
  | "revision_current"

export interface StaticProofNode {
  id: string
  location: SourceLocation
  fact: string
  evidenceId: string
}

export interface StaticProofEdge {
  fromNodeId: string
  toNodeId: string
  predicate: string
  evidenceId: string
  dynamic: boolean
  dynamicValidationId?: string
}

export type BlockingProof =
  | {
      kind: "static_path"
      nodes: [StaticProofNode, ...StaticProofNode[]]
      edges: [StaticProofEdge, ...StaticProofEdge[]]
      baseToHeadDeltaEvidenceId: string
      unresolvedAssumptions: []
    }
  | {
      kind: "head_vs_base_failure"
      comparisonCheckId: string
      headResultId: string
      baseResultId: string
      environmentDigest: string
    }
  | {
      kind: "tool_failure"
      toolResultId: string
      ruleId: string
      changedBehaviorEvidenceId: string
      falsePositiveControlIds: string[]
    }

export type BlockingDecision =
  | {
      findingId: string
      eligible: false
      failedInvariantIds: string[]
      reason: string
    }
  | {
      findingId: string
      eligible: true
      findingDigest: string
      scopeDigest: string
      evidenceRevision: number
      challengeRevision: number
      proof: BlockingProof
      confirmedVerifierAttemptId: string
      invariantResults: Record<BlockingInvariantId, "passed">
      reason: string
    }

export interface CheckResult {
  id: string
  commandRequestId: string
  cwd: string
  status: ValidationStatus
  exitCode?: number
  durationMs?: number
  outputArtifactId?: string
  reason?: string
}

export interface VerifiedCheckSnapshot {
  root: string
  repositoryRoot: string
  headSha: string
  scopeDigest: string
  isolation: "disposable_worktree" | "qualified_immutable_snapshot"
}

export interface CommandPolicy {
  policyId: string
  trustSource: "cli" | "protected_base"
  allowedExecutableDigests: Record<string, string[]>
  allowedEnvironmentKeys: string[]
  environmentValuePolicyIds: Record<string, string>
  allowedReadRoots: string[]
  allowedWriteRoots: string[]
  allowedNetworkOrigins: string[]
  maxProcesses: number
  timeoutMs: number
  maxOutputBytes: number
  verifiedSnapshot?: VerifiedCheckSnapshot
  policyDigest: string
}

export interface CommandRequest {
  id: string
  executable: string
  executableDigest: string
  argv: [string, ...string[]]
  shell: false
  cwd: string
  environment: Record<string, string>
  environmentDigest: string
  readRoots: string[]
  writeRoots: string[]
  networkOrigins: string[]
  definitionSource: "cli" | "protected_base" | "pr_head_proposal"
  snapshotHeadSha: string
  snapshotScopeDigest: string
  policyDigest: string
  requestDigest: string
}

export interface ComparisonCheckResult {
  id: string
  commandRequestDigest: string
  baseSnapshotDigest: string
  headSnapshotDigest: string
  environmentDigest: string
  baseResultId: string
  headResultId: string
  comparable: boolean
  differenceAttributableToPatch: boolean
  reason: string
}

export type JiraTitleDecision =
  | {
      applicability: "not_applicable"
      title: string
      titleDigest: string
      recognizerVersion: string
      detectedKeys: []
      decisionDigest: string
    }
  | {
      applicability: "required"
      title: string
      titleDigest: string
      recognizerVersion: string
      detectedKeys: [string, ...string[]]
      decisionDigest: string
    }

export type PassedJiraKeyResolution = {
  issueKey: string
  status: "passed"
  normalizedIssueArtifactId: string
  errorArtifactId?: never
}

export type FailedJiraKeyResolution =
  | {
      issueKey: string
      status: "missing" | "unauthorized" | "unavailable" | "malformed"
      normalizedIssueArtifactId?: never
      errorArtifactId: string
    }
  | {
      issueKey: string
      status: "ambiguous"
      normalizedIssueArtifactId: string
      errorArtifactId: string
    }

export type JiraKeyResolution = PassedJiraKeyResolution | FailedJiraKeyResolution

export type JiraTitleContext =
  | {
      titleDecisionDigest: string
      resolutions: [PassedJiraKeyResolution, ...PassedJiraKeyResolution[]]
      failedIssueKeys: []
      normalizedIssueArtifactIds: [string, ...string[]]
      resolutionStatus: "passed"
      contextDigest: string
    }
  | {
      titleDecisionDigest: string
      resolutions: [JiraKeyResolution, ...JiraKeyResolution[]]
      failedIssueKeys: [string, ...string[]]
      normalizedIssueArtifactIds: string[]
      resolutionStatus: "failed" | "blocked"
      contextDigest: string
    }

export interface JiraNormalizationPolicy {
  schemaVersion: number
  normalizationVersion: string
  acceptanceCriteriaFieldIds: string[]
  acceptanceCriteriaHeadingTokens: string[]
  headingMatch: "unicode_nfkc_casefold_exact"
  locale: string
  acceptedNodeTypes: Array<"taskItem" | "listItem">
  ordering: "configured_fields_then_adf_document_order"
  trustSource: "cli" | "protected_base" | "package_default"
  policyDigest: string
}

export interface NormalizedCriterion {
  issueKey: string
  jiraIssueId: string
  fieldId: string
  adfJsonPointer: string
  ordinal: number
  normalizedText: string
  normalizationVersion: string
  criterionId: string
  criterionDigest: string
}

export interface AmbiguousCriterionGroup {
  issueKey: string
  fieldId: string
  adfJsonPointers: string[]
  rawTextDigests: string[]
  reason: string
}

export interface NormalizedJiraIssue {
  issueKey: string
  jiraIssueId: string
  restSchemaVersion: string
  adfSchemaVersion: string
  normalizationPolicyDigest: string
  sourceFieldDigests: Record<string, string>
  criteria: NormalizedCriterion[]
  ambiguities: AmbiguousCriterionGroup[]
  artifactDigest: string
}

export interface JiraCriterionCoverage {
  issueKey: string
  criterionId: string
  criterionDigest: string
  disposition: "satisfied" | "violated" | "ambiguous"
  evidenceIds: string[]
  validationAttemptId: string
  reason: string
}

export interface ReviewDimensionPlanItem {
  planItemId: string
  coverageUnitId: string
  policyPackId: string
  policyPackVersion: string
  policyPackDigest: string
  dimensionId: string
  applicability: "required" | "not_applicable"
  applicabilityPredicateId: string
  detectorEvidenceIds: string[]
}

export interface ReviewDimensionPlan {
  items: [ReviewDimensionPlanItem, ...ReviewDimensionPlanItem[]]
  policyResolverDigest: string
  planDigest: string
}

export interface ChangeCoveragePlan {
  items: [ChangeCoveragePlanItem, ...ChangeCoveragePlanItem[]]
  planDigest: string
}

export type ReviewDimensionResult =
  | {
      planItemId: string
      status: "checked"
      analysisAttemptId: string
      inspectionEvidenceIds: [string, ...string[]]
      checkResultIds: string[]
      candidateIds: [string, ...string[]]
      noFindingReason?: never
      dispositionReason: string
    }
  | {
      planItemId: string
      status: "checked"
      analysisAttemptId: string
      inspectionEvidenceIds: [string, ...string[]]
      checkResultIds: string[]
      candidateIds: []
      noFindingReason: string
      dispositionReason: string
    }
  | {
      planItemId: string
      status: "blocked"
      analysisAttemptId?: string
      inspectionEvidenceIds: string[]
      checkResultIds: string[]
      candidateIds: []
      noFindingReason?: never
      dispositionReason: string
    }
  | {
      planItemId: string
      status: "not_applicable"
      analysisAttemptId?: never
      inspectionEvidenceIds: string[]
      checkResultIds: []
      candidateIds: []
      noFindingReason?: never
      dispositionReason: string
    }

export type ConventionalFindingComment =
  | {
      label: "issue"
      decoration: "blocking" | "non-blocking"
      subject: string
      discussion: string
    }
  | {
      label: "suggestion"
      decoration: "non-blocking"
      subject: string
      discussion: string
    }

export interface BitbucketInlineCoordinate {
  path: string
  from?: number
  to?: number
  start_from?: number
  start_to?: number
  diffHunkArtifactId: string
  diffDigest: string
}

export type PublicationAction =
  | {
      kind: "inline_create"
      findingId: string
      findingDigest: string
      comment: ConventionalFindingComment
      coordinate: BitbucketInlineCoordinate
      publicationKey: string
      payloadDigest: string
    }
  | {
      kind: "top_level_clean_create"
      body: "Looks good to me — no problems found."
      publicationKey: string
      payloadDigest: string
    }
  | {
      kind: "reply_create"
      parentRemoteCommentId: string
      supersededFindingId: string
      supersededCommentDigest: string
      comment: {
        label: "issue"
        decoration: "non-blocking"
        subject: "Correction to prior review"
        discussion: string
      }
      publicationKey: string
      payloadDigest: string
    }

export interface PublicationIntent {
  destination: { workspace: string; repository: string; pullRequestId: number }
  headSha: string
  titleDigest: string
  reviewRevision: number
  actions: PublicationAction[]
  evidenceDigests: string[]
  intentDigest: string
}

export interface PublicationIdentity {
  expectedActorUuid: string
  markerKeyId: string
  bitbucketCredentialHandleId: string
  markerKeyHandleId: string
  trustSource: "interactive_credential_broker" | "automation_policy_broker"
  provenanceArtifactId: string
  identityDigest: string
}

export interface InteractiveApproval {
  authority: "human"
  destinationDigest: string
  headSha: string
  titleDigest: string
  reviewRevision: number
  intentDigest: string
  payloadDigests: [string, ...string[]]
  publicationIdentityDigest: string
  nonce: string
  expiresAt: string
  userProvenanceArtifactId: string
  approvalDigest: string
}

export interface AutomationPolicyInput {
  schemaVersion: number
  allowedDestinations: Array<{
    workspace: string
    repository: string
    environment: "non_production" | "production"
  }>
  allowedActions: Array<
    | "bitbucket.pr.comment.inline.issue"
    | "bitbucket.pr.comment.top_level.clean"
    | "bitbucket.pr.comment.reply.correction"
  >
  publicationLeaseProviderId: string
  expectedActorUuid: string
  markerKeyId: string
  protectedBaseRefs: string[]
  qualification: {
    harness: "copilot" | "opencode"
    requiredLevel: "contract_ready" | "non_production_live_qualified"
    qualificationDigest: string
  }
  expiresAt?: string
}

export interface TrustedAutomationPolicy extends AutomationPolicyInput {
  policyDigest: string
  trustArtifactId: string
  source: "explicit_cli_path" | "trusted_base_revision"
}

export interface ProductionReleaseAuthorization {
  authorizationId: string
  operatorId: string
  automationPolicyDigest: string
  qualificationDigest: string
  harness: "copilot" | "opencode"
  allowedDestinations: Array<{ workspace: string; repository: string }>
  issuedAt: string
  expiresAt: string
  authorizationDigest: string
  canonicalPathDigest: string
}

export interface PublicationLease {
  key: string
  ownerId: string
  fencingToken: string
  acquiredAt: string
  expiresAt: string
  providerAttestationArtifactId: string
}

export interface PublicationLeaseProvider {
  acquire(key: string, ownerId: string, timeoutMs: number): Promise<PublicationLease>
  renew(lease: PublicationLease): Promise<PublicationLease>
  isHeld(lease: PublicationLease): Promise<boolean>
  release(lease: PublicationLease): Promise<void>
}

export type PublicationActionState =
  | { state: "planned" }
  | { state: "posting"; requestDigest: string; startedAt: string }
  | { state: "adopted"; remoteCommentId: string; remoteContentDigest: string }
  | { state: "posted"; remoteCommentId: string; remoteContentDigest: string }
  | { state: "blocked"; reason: string }
  | { state: "unknown"; requestDigest: string; recoveryRequired: true }

export interface SignedPublicationMarker {
  markerVersion: number
  publicationKey: string
  payloadDigest: string
  expectedActorUuid: string
  markerKeyId: string
  markerMac: string
}

declare const authorizedPublicationBrand: unique symbol
export interface AuthorizedPublication {
  readonly [authorizedPublicationBrand]: true
  authorizationArtifactId: string
  publicationIdentityDigest: string
  intentDigest: string
  replayTokenDigest: string
}

export type HostCapabilityId = "scm.bitbucket.pr.read" | "tracker.jira.issue.read"

export interface HostArtifact<Payload> {
  schemaVersion: 1
  capabilityId: HostCapabilityId
  operation: "pr.snapshot" | "issue.snapshot"
  provenance: {
    harness: "copilot" | "opencode"
    capabilityName: string
    invocationId: string
    capturedAt: string
  }
  payload: Payload
  payloadDigest: string
}

export type ModelRole = "coordinator" | "intent_reader" | "risk_analyzer" | "finding_verifier"

export interface FeedbackEnvelope {
  stepId: string
  subcheckId: string
  role: ModelRole
  attempt: number
  attemptEpoch: number
  rejectedAttemptId: string
  effectiveInputDigest: string
  outputFingerprint: string
  rejectionKind: "correctable_output" | "evidence_gap" | "deterministic_blocker"
  violatedInvariantIds: string[]
  missingEvidenceIds: string[]
  allowedNextAction: "retry_same_step" | "request_evidence" | "blocked"
}
```

Raw model output is never treated as a `VerifiedFinding` or `BlockingDecision`. It must parse into a candidate schema and pass deterministic finding validation. Model agreement may support an audit trail, but it is not evidence by itself.

### 10.1 Canonicalization and digest contract

Every digest in this specification uses a single package-owned `CanonicalDigest` service and a versioned domain-separated envelope:

```ts
interface DigestEnvelope {
  algorithm: "sha256"
  canonicalization: "jcs-rfc8785" | "utf8-lf" | "raw-bytes"
  domain: string
  schemaVersion: number
  projectionId: string
  value: unknown
}
```

- Every digestable artifact has a schema-registered `projectionId` that lists included fields and excludes its own derived digest plus signatures/MACs computed from that digest. For example, `ev.jira-issue.v1` excludes `artifactDigest`, `ev.publication-intent.v1` excludes `intentDigest`, and `ev.policy.v1` excludes `policyDigest`. Unknown fields or an unregistered/self-referential projection fail validation; implementations never hash an object by simply deleting whichever property happens to be named `digest`.
- JSON values must be valid I-JSON and are serialized with RFC 8785 JCS before hashing; duplicate keys, non-finite numbers, lone surrogates, or unsupported values fail validation. The domain, schema, projection, algorithm, and canonicalization fields are part of the JCS envelope.
- Text is UTF-8 with LF line endings only when that artifact's schema explicitly defines text normalization. For `utf8-lf` and `raw-bytes`, `value` is exactly `{ byteLength, payloadBase64url }`; the full envelope is JCS-serialized, so metadata/payload framing is unambiguous while Base64url decodes to the normalized text bytes or exact source/binary bytes. Paths are repository-relative POSIX separators with no `.`/`..` segments and case preserved.
- Arrays retain schema-defined order. Set-like collections are sorted by a schema-defined stable key before JCS; implementations may not sort arrays generically.
- The envelope's `domain` prevents reuse across artifact types, for example `ev.scope.v1`, `ev.finding.v1`, `ev.policy.v1`, `ev.title.v1`, and `ev.publication-intent.v1`.
- `CanonicalDigest` has golden vectors for JSON, normalized text, and arbitrary raw bytes plus every registered derived-field projection, shared by Copilot, OpenCode, run-store replay, installers, and evals. A canonicalization change requires a schema/workflow version migration; it cannot silently reinterpret an existing run.

### 10.2 Runtime enforcement boundaries

TypeScript discriminated unions and the `AuthorizedPublication` brand improve implementation ergonomics but are not security boundaries after compilation. `BitbucketPublisher.publish()` accepts the branded object only as an API shape, then independently replays ledger truth, reconstructs the authority tuple, validates its digest, and compares it with current remote/policy/lease state. An architecture rule forbids type assertions to `AuthorizedPublication` outside `publication-gate.ts`, and tests call the compiled JavaScript publisher with forged objects to prove fail-closed behavior.

Similarly, a nonempty `BlockingProof` is not sufficient. `BlockingFindingGate` resolves every node/edge/evidence ID, validates edge ordering and predicates, requires validation for each dynamic edge, verifies the base-to-head delta or paired comparison/tool result, rejects unresolved assumptions, and then constructs the complete `Record<BlockingInvariantId, "passed">`. Neither the verifier nor a deserializer may supply that record as trusted truth.

## 11. Mandatory workflow

The workflow definition is versioned in TypeScript. To keep the system understandable for other engineers, v1 uses eight coarse stages with named deterministic subchecks instead of many model-visible micro-stages. Every stage is required; an individual subcheck may be `not_applicable` only when its validator accepts a concrete reason.

PR runs have a deterministic bootstrap transaction before the eight stages: append `bootstrap_planned`; load/validate trusted automation authority when requested; fetch PR identity/title/base/head; append the typed `jira_title_decided`; then freeze `run_planned` from that exact decision. Bootstrap has its own reducer/validators and is included in final replay; it is not an informal pre-step that can be skipped. A title/head change detected before `run_planned` discards the unplanned acquisition and restarts bootstrap rather than mixing snapshots.

| Order | Stage ID               | Required artifact                                                                                                       | Completion gate                                                                                                                                                                              |
| ----: | ---------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|     1 | `preflight_scope`      | Harness/model preflight, runtime/config report, immutable `scopeDigest`, base/head or working-tree snapshot, exclusions | Source is unambiguous; required role bindings exist; actual models match policy; repository is readable; secrets are redacted                                                                |
|     2 | `acquire_and_profile`  | Normalized diff, changed-file metadata, PR-title Jira decision/context, capability bindings, and `RepositoryProfile`    | Input digests match; every file/hunk is indexed; required capabilities conform; title Jira keys are all resolved or explicitly `not_applicable`; detected commands cite provenance           |
|     3 | `coverage_and_context` | Immutable `ChangeCoveragePlan`, `ReviewDimensionPlan`, selected policy-pack manifests, context bundles, and impact map  | Every reviewable hunk and every required `(coverageUnitId, dimensionId)` plan item exists; exclusions/applicability are compiled-policy decisions; required context is loaded or blocked     |
|     4 | `analyze`              | Schema-valid candidates, `ChangeInspectionResult`, and `ReviewDimensionResult` artifacts                                | Every stage-3 plan item has exactly one scoped result tied to the analyzer attempt and evidence; candidates cite changed behavior; candidate IDs XOR a concrete no-finding reason is present |
|     5 | `verify_and_check`     | Candidate dispositions, disproof records, check plan/results, `JiraCriterionCoverage`, and blocking decisions           | Every candidate and every criterion from every required Jira issue is resolved; checks are truthful; blocking eligibility satisfies its stronger proof contract and isolated verification    |
|     6 | `reconcile`            | Final findings reconciled against checks, counterevidence, duplicates, and Jira intent                                  | Contradicted/unsupported findings are removed or revised; severity, confidence, and blocker labels are consistent                                                                            |
|     7 | `render_and_quality`   | Canonical JSON, local Markdown, proposed PR payload, and quality report                                                 | All prior stages/subchecks pass; counts/digests agree; no secret leakage; open questions and unsupported concerns are absent from the default PR payload                                     |
|     8 | `finalize`             | Immutable final review digest and run summary                                                                           | Event replay is valid; zero required gates are missing; live head is unchanged; final artifact is persisted before one flushed finalization event records its digest                         |

`publish` is a separate optional operation, not a review stage. This prevents a high-quality local review from being considered incomplete merely because the user did not request an external write.

### 11.1 Allowed transitions

```text
pending -> running -> succeeded
                   -> failed -> running (retry)
                   -> blocked -> running (resume after blocker is resolved)

subcheck pending -> not_applicable  // validator-approved reason only
```

No transition may jump over a planned predecessor. The orchestrator acquires a per-run lease before starting a stage. A crashed `running` stage becomes retryable after lease expiry but its original attempt event remains in the ledger.

### 11.2 Enforcing “no skipped steps”

The following controls are all required:

1. The workflow graph and artifact validators are compiled TypeScript, not prompt text.
2. The first event records the immutable bootstrap plan. For a PR, `jira_title_decided` then commits identity/title/key evidence obtained with only Bitbucket-read capability; the complete capability/stage/subcheck plan is frozen in `run_planned` from that decision before Jira fetch/model analysis begins.
3. A step starts only when all predecessor steps have terminal valid outcomes.
4. A step succeeds only after its artifact schema, digest, and stage-specific invariants validate.
5. Required stages reject `not_applicable`; every reviewable hunk needs a coverage disposition.
6. Each planned `(coverageUnitId, dimensionId)` needs exactly one `checked`, `not_applicable`, or `blocked` result with matching plan/policy/evidence digests; a model cannot create, remove, merge, or re-scope plan items.
7. `finalize` replays the authoritative event ledger and fails on missing, invalid, out-of-order, corrupt, or stale work.
8. `publish` independently replays the finalization gates and rechecks head/scope digest.
9. Evals intentionally attempt illegal transitions and must observe deterministic rejection.

These controls prove structural completeness and provenance: every required item was planned and received a validator-accepted disposition. They do not prove that a classifier, model, or policy made the substantively correct decision. Independent fixture oracles, guarded controls, live qualification, and human review provide that separate correctness evidence.

### 11.3 Validator-driven feedback loop

Every model-owned stage runs through the same bounded loop:

1. The reducer computes the sole allowed next stage and the core records `step_started`.
2. The harness invokes exactly one configured role with bounded input artifact IDs and a JSON schema.
3. The core records actual agent/provider/model/session metadata, rejects binding drift, then validates schema, scope, provenance, evidence digests, and stage invariants.
4. On acceptance, the core appends `step_succeeded`, rebuilds the state projection, and re-audits the entire stream before advancing.
5. On rejection, the core appends `artifact_rejected` and `feedback_issued`, then creates a `FeedbackEnvelope` containing invariant IDs and missing evidence—not wording that tells the model to force a pass.
6. A centralized validator taxonomy maps schema/shape/provenance defects that the same worker can correct to `correctable_output`; a referenced-but-not-yet-loaded permitted artifact to `evidence_gap`; and stale scope/head/title, corrupt digests, forbidden access, missing trust, or other non-model conditions to `deterministic_blocker`. Stage validators return invariant IDs; they cannot choose a cheaper retry class ad hoc.
7. Correctable output errors retry the same `(stage, subcheck, role, subject artifact)` only. Evidence gaps create a typed `EvidenceRequest`; the core acquires permitted context, appends a new input artifact, invalidates the dependent proposal, and may reinvoke the worker. Deterministic/internal or unsafe evidence failures block without wasting a model invocation.
8. The default lifetime ceiling for each `(runId, subcheckId)` is three total model invocations and two accepted evidence expansions. The initial call, correction calls, and every post-expansion call consume the same three-invocation counter regardless of input digest or epoch; evidence acquisition consumes only its expansion counter, so the limits are not multiplied. Infrastructure start/transport retries use a separate maximum of two and may not create an unrecorded model invocation; an invocation accepted by the host but returning an uncertain outcome consumes the invocation counter.
9. Identical output fingerprints or unchanged effective inputs may block before the ceiling. `canStartAttemptEpoch(previous, next)` returns true only when a digest tied to the previous `violatedInvariantIds` or `missingEvidenceIds` changes—relevant input/evidence, the exact role binding/prompt/policy, or the deterministic blocker artifact—and lifetime budget remains. An epoch is a fencing/scheduling generation for materially changed input; it never resets a counter. Unrelated config/version changes cannot start one.
10. Exhaustion appends `step_blocked` and remains exhausted across resume/epoch for that run/subcheck. Correcting authoritative Jira/repository input after lifetime exhaustion requires an explicitly new run linked to the blocked run; identical effective input is rejected, and total epochs in a non-exhausted run remain capped.

Same-stage correction is issued only by `feedback-controller.ts`, and every retry/evidence request counts against its recorded budget. Harness stop hooks may check whether the top-level run reached a terminal state, but they must not create uncounted worker retries. The TypeScript loop remains authoritative when hooks are absent, disabled, timed out, or fail open. “Continue until checked” means pass every gate or stop visibly blocked; it never means an infinite agent loop.

### 11.4 Exhaustive change coverage

The workflow must not use model-defined phrases such as “risk-bearing change” as a skip boundary. Planning and inspection are separate immutable artifacts so stage 3 never claims analysis that has not happened:

```ts
interface ChangeCoveragePlanItem {
  unitId: string
  unitKind: "hunk" | "binary" | "rename" | "deletion"
  path: string
  plannedDisposition: "inspect" | "exclude" | "unsupported"
  planReason: string
  classifierOrPolicyId?: string
  contextArtifactIds: string[]
  planDigest: string
}

type ChangeInspectionResult =
  | {
      unitId: string
      planDigest: string
      disposition: "inspected"
      analysisAttemptId: string
      inspectionEvidenceIds: [string, ...string[]]
      candidateIds: [string, ...string[]]
      noFindingReason?: never
      dispositionReason: string
      limitations: string[]
    }
  | {
      unitId: string
      planDigest: string
      disposition: "inspected"
      analysisAttemptId: string
      inspectionEvidenceIds: [string, ...string[]]
      candidateIds: []
      noFindingReason: string
      dispositionReason: string
      limitations: string[]
    }
  | {
      unitId: string
      planDigest: string
      disposition: "excluded" | "unsupported"
      analysisAttemptId?: never
      inspectionEvidenceIds: string[]
      candidateIds: []
      noFindingReason?: never
      dispositionReason: string
      limitations: string[]
    }
```

`inspected` requires nonempty changed/context evidence, the analysis attempt that received the unit, and exactly one of nonempty candidate IDs or a concrete no-finding disposition. Results cannot change the stage-3 plan or reuse evidence from another unit. `excluded` requires the compiled classifier/policy ID from its plan rather than free text alone. Generated, vendored, binary, rename, deletion, or intentionally excluded units still receive a recorded plan and result. An unsupported behavior-bearing unit blocks completion/publication; a policy-approved non-executable unsupported unit may produce only a visibly partial local review. A zero-finding partial review must say “no verified findings within inspected coverage,” never imply the whole change is clean. Reconcile/finalize reject every missing, duplicate, cross-wired, or plan-digest-mismatched result.

## 12. Local run store and logger

V1 uses an inspectable file-backed `RunStore`. This avoids a native database dependency for engineers sharing the package while preserving deterministic replay, crash recovery, and skip detection. A future SQLite adapter is considered only after demonstrated need and must pass the same conformance suite; a run must never dual-write two authoritative stores.

```text
.ev-ultra-review/runs/<run-id>/
├── events.jsonl                 # authoritative append-only event stream
├── ledger-head.json             # atomic expected sequence/digest checkpoint
├── state.json                   # derived, disposable human-readable projection
├── logs.jsonl                   # redacted operational logs; not workflow truth
├── artifacts/<sha256>.json      # immutable typed artifacts
├── review.json
├── report.md
└── run.lock
```

Minimum event contract:

```ts
interface RunEvent {
  schemaVersion: number
  workflowVersion: string
  runId: string
  sequence: number
  reviewRevision: number
  stepId: string
  subcheckId?: string
  planItemId?: string
  attempt: number
  attemptEpoch: number
  fencingToken: string
  type:
    | "bootstrap_planned"
    | "automation_policy_loaded"
    | "jira_title_decided"
    | "run_planned"
    | "run_resumed"
    | "lease_acquired"
    | "lease_expired"
    | "step_started"
    | "model_invocation_started"
    | "model_invocation_completed"
    | "transition_rejected"
    | "artifact_rejected"
    | "artifact_accepted"
    | "evidence_requested"
    | "evidence_fulfilled"
    | "feedback_issued"
    | "step_succeeded"
    | "step_failed"
    | "step_blocked"
    | "challenge_received"
    | "challenge_dispositioned"
    | "downstream_invalidated"
    | "downstream_revalidated"
    | "ledger_recovered"
    | "run_finalized"
    | "run_cancelled"
    | "run_stale"
    | "publication_prepared"
    | "publication_preflight_requested"
    | "publication_preflight_completed"
    | "publication_requested"
    | "publication_approved"
    | "publication_policy_authorized"
    | "publication_lease_acquired"
    | "publication_lease_released"
    | "publication_action_started"
    | "publication_action_adopted"
    | "publication_action_unknown"
    | "publication_comment_completed"
    | "publication_comment_blocked"
    | "publication_completed"
    | "publication_partial"
    | "publication_failed"
  timestamp: string
  payloadArtifactId?: string
  artifactIds: string[]
  payloadDigest: string
  previousEventDigest: string
  eventDigest: string
  validationErrors?: string[]
}
```

### 12.1 File-store invariants

- Only the TypeScript `RunStore` may create workflow events. Models and harness agents can only return proposed artifacts.
- A conformance-tested platform `RunLockProvider` performs a no-follow/symlink-safe open inside a restrictive owner-validated run directory, holds a kernel/OS advisory lock on that close-on-exec non-inherited handle for the entire append/checkpoint critical section, and releases on process/handle death. Heartbeat age alone never authorizes a second writer. Immediately before every critical write, the store revalidates lock ownership/fencing and compares `fstat(lockedFd)` device/inode identity with `lstat(lockPath)`; a missing, replaced, symlinked, or differently owned directory entry fails closed while the old handle remains locked. Fencing rejects late worker results but is not a substitute for mutual exclusion. Unsupported locking/identity primitives block the run.
- Event sequence and SHA-256 hash chaining detect internal removal, editing, duplication, and reordering. `previousEventDigest` is `GENESIS` for sequence 1; `eventDigest` uses section 10.1 with the `eventDigest` field omitted.
- `ledger-head.json` is atomically replaced after each flushed append and records the expected last sequence/digest. A file shorter than its checkpoint fails closed, detecting valid-suffix rollback unless an actor also tampers with both local files. The design detects accidental/local inconsistency; it is not tamperproof against a privileged attacker.
- Durable ordering is: write artifact/checkpoint temp file; sync the file; rename into place; sync the parent directory where supported; append the event; sync `events.jsonl`; write/sync/rename `ledger-head.json`; then sync its parent directory. A platform that cannot provide the required semantics must report its weaker durability class and is ineligible for automated publication until its conformance fault suite passes.
- Finalization writes/flushes/renames `review.json` first; `run_finalized` is the single logical commit record referencing its digest. A crash before that event leaves an ignored orphan, not a finalized run.
- `state.json` is regenerated by reducing `events.jsonl`, written by atomic rename, and can always be deleted/rebuilt.
- Workflow-bearing events reference a versioned typed payload artifact; `run_planned`, model attempts, feedback/evidence, challenges/invalidation, publication authorizations, publication, and finalization cannot rely on an opaque digest alone.
- Resume verifies the checkpoint, full chain, typed payloads, and artifact digests. A sequence gap, unknown event, stale artifact, invalid transition, or missing checkpoint fails closed.
- Safe tail recovery never silently truncates. It verifies the checkpointed prefix, then parses and hash-validates complete lines forward. A complete valid suffix is adopted and checkpointed; only an unparseable/torn final byte range is quarantined before `ledger_recovered` is appended. A complete event with a wrong sequence/hash/artifact is corruption and fails closed—it is never classified as a crash tail. Crash tests use subprocess termination at every write/sync/rename boundary.
- Finalization and publication independently replay `events.jsonl`; neither trusts `state.json` or an in-memory agent claim.
- Harness permissions/hooks deny model writes to `.ev-ultra-review/**` as defense in depth.

### 12.2 Operational logger

`logs.jsonl` records redacted diagnostics such as durations, adapter calls, retry counts, and non-secret errors. It observes controller events but cannot advance workflow state. `inspect --watch` renders `state.json`; `audit` replays the authoritative event stream.

The store/logger must not record credentials, complete environment dumps, authorization headers, unrestricted command output, or raw model context unnecessarily. Stored text is redacted and size-limited.

### 12.3 Future storage adapters

SQLite may be evaluated after the file backend is stable and teams demonstrate a need for concurrent readers or cross-run queries. It is not present in the v1 layout or release gate. Any future adapter must preserve this event model and pass the same conformance suite rather than introduce a second workflow definition.

## 13. Framework-agnostic repository analysis

The orchestrator core must not contain React-, Strapi-, Java-, Python-, or other framework-specific review rules. Framework knowledge belongs in detected repository context or optional adapters.

### 13.1 Repository profile

`RepositoryProfile` includes:

- repository root and current commit;
- instruction files (`AGENTS.md`, repository documentation, contributing guides);
- languages inferred from changed files and repository manifests;
- package/workspace boundaries;
- build, type-check, lint, and test commands with provenance;
- test file patterns discovered from configuration and existing layout;
- generated, vendored, lock, binary, and migration file classification;
- import/dependency resolution capabilities;
- environment limitations and missing dependencies.

Command discovery uses, in order:

1. explicit user configuration;
2. repository instructions;
3. CI configuration;
4. manifest scripts or standard tool configuration;
5. conservative ecosystem defaults supplied by a detector adapter.

Discovered commands are data. They do not execute until the command policy approves them.

### 13.2 Detector and resolver interfaces

```ts
export interface SnapshotFile {
  path: string
  contentArtifactId: string
  contentDigest: string
  mode: number
  classification: "source" | "test" | "configuration" | "generated" | "vendored" | "binary"
}

export interface RepositorySnapshot {
  scopeDigest: string
  rootArtifactId: string
  files: SnapshotFile[]
}

export interface Detection {
  detectorId: string
  kind: "language" | "framework" | "build" | "test" | "package" | "generated"
  value: string
  evidenceIds: [string, ...string[]]
}

export interface RepositoryProfile {
  scopeDigest: string
  detections: Detection[]
  packageRoots: string[]
  instructionEvidenceIds: string[]
  profileDigest: string
}

export interface ChangedSymbol {
  symbolId: string
  location: SourceLocation
  hunkArtifactIds: [string, ...string[]]
}

export interface ContextRequirement {
  requirementId: string
  evidenceKind: Evidence["kind"]
  minimumCardinality: number
  closure: "none" | "callers" | "configuration" | "tests" | "callers_configuration_tests"
  mandatory: boolean
}

export interface ContextBudget {
  maxFiles: number
  maxBytes: number
}

export interface ContextBundle {
  changeId: string
  orderedEvidenceIds: [string, ...string[]]
  omittedEvidence: Array<{ candidateId: string; reason: string }>
  bundleDigest: string
}

export interface ContextSelectionManifest {
  scopeDigest: string
  changeId: string
  requirementIds: string[]
  consideredCandidateIds: string[]
  orderedInputArtifactIds: [string, ...string[]]
  omitted: Array<{ candidateId: string; reason: string }>
  truncationBlocks: Array<{ requirementId: string; reason: string }>
  committedSourceSequences: number[]
  manifestDigest: string
}

export interface ChangeIndex {
  scopeDigest: string
  changedSymbols: ChangedSymbol[]
  changedPaths: string[]
}

export interface ProposedCheck {
  id: string
  purpose: string
  command: CommandRequest
  provenanceEvidenceIds: [string, ...string[]]
}

export interface RepositoryDetector {
  id: string
  detect(snapshot: RepositorySnapshot): Promise<Detection[]>
}

export interface ContextResolver {
  supports(profile: RepositoryProfile, path: string): boolean
  resolve(change: ChangedSymbol, budget: ContextBudget): Promise<ContextBundle>
}

export interface CheckProvider {
  discover(profile: RepositoryProfile, changes: ChangeIndex): Promise<ProposedCheck[]>
}
```

V1 must include a generic Git/text resolver plus detector adapters for common manifest families. Unsupported languages still receive a diff-and-text-context review with explicit impact-analysis limits.

### 13.3 Context budget

Context is selected by relevance rather than raw repository size. Priority order:

1. changed hunk and containing symbol/block;
2. directly referenced definitions and configuration;
3. direct callers/consumers and public interface declarations;
4. relevant tests and fixtures;
5. repository conventions and Jira acceptance criteria;
6. broader analogous implementations only when needed.

Every included context item records why it was selected. Truncation is explicit in the final coverage statement.

Selection is deterministic. Candidates sort by the priority tier above, then dependency/call-graph distance, exact changed-symbol overlap, repository-relative path byte order, location, and artifact digest. Each policy plan item declares typed `ContextRequirement` values—mandatory evidence kinds, minimum cardinality, and bounded caller/config/test closure—and the core commits a typed `ContextSelectionManifest` with all considered, ordered included, omitted, and truncated candidates, committed source sequences, byte/token estimates, and tie-break values. The accepted `ModelAttempt` binds that manifest digest and the exact ordered input artifact IDs; validation rejects a different subset/order or any input whose committed source sequence is not earlier than invocation.

Mandatory context is never silently truncated. The controller first shards/replans, then uses a typed evidence request; if the minimum still cannot be loaded, the exact plan item is `blocked` (or the local report is explicitly partial when policy allows) and no clean publication is possible. Optional omissions remain limitations. Every context artifact's committed event sequence must precede `model_invocation_started`; evidence created or loaded afterward cannot support that attempt, and host compaction that drops a required artifact invalidates the result.

### 13.4 Technology-aware review policy

Framework agnostic does not mean domain blind. A deterministic `ReviewPolicyResolver` derives applicable policy packs from changed paths, manifests, build configuration, imported platform APIs, repository instructions, and public interface changes. The resolved plan and detector evidence are committed before analysis. Models receive only the applicable dimensions and evidence; they may propose findings but cannot mark a dimension complete or not applicable.

Every reviewable code change receives these baseline dimensions:

| Dimension                       | Required inspection                                                                                                                                                                                            |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness and resilience      | Behavior, edge cases, error handling, cleanup, concurrency, state transitions, and regression tests                                                                                                            |
| Security and privacy            | Trust boundaries, authorization, validation, injection, secret/PII exposure, unsafe defaults, and abuse paths                                                                                                  |
| Readability and maintainability | Naming, control-flow clarity, local conventions, explainable complexity, and change comprehensibility                                                                                                          |
| Dependencies and supply chain   | Necessity, lock/manifests consistency, version compatibility, provenance, known vulnerability evidence when an approved scanner/advisory source is available, transitive impact, and unused/duplicate packages |
| Responsibility and coupling     | Single-responsibility/cohesion, separation of concerns, dependency direction, and avoidable cross-layer coupling                                                                                               |
| Duplication                     | Newly introduced or materially worsened duplicated behavior, validation, constants, or business rules—not superficial token similarity                                                                         |
| Performance and resources       | Complexity, repeated I/O, query/network amplification, leaks, and hot-path regressions when the changed path makes them relevant                                                                               |
| Tests and contracts             | Changed behavior coverage, public contract compatibility, boundary cases, and meaningful failure assertions                                                                                                    |

Specialized packs extend, but never replace, the baseline:

- **Frontend/web:** semantic structure, keyboard operation and focus, accessible names/roles/states, labels and error identification, responsible ARIA, responsive/loading/error states, client-side security, bundle/rendering impact, and repository UI conventions. Use the repository's accessibility policy when present; otherwise use WCAG 2.2 Level AA as the target. Do not claim contrast, focus visibility, screen-reader behavior, or visual breakage without rendered, computed, or tool-backed evidence.
- **Java/JVM:** configured language/runtime level, nullability, exception boundaries, resource closure, concurrency/thread safety, immutability, collections/generics, serialization, logging/secrets, dependency/configuration hygiene, and repository/framework conventions. Framework-specific rules activate only when detection proves that framework is in scope.
- **APIs:** authentication and authorization, object/function-level access, input/schema validation, status and error semantics, idempotency, backward compatibility/versioning, pagination/rate limits, content types, sensitive data, observability, and abuse resistance. API security checks use the current OWASP API Security risks as a threat-model input, not as unsupported proof of a defect.
- **Mobile:** detected Android, iOS, or cross-platform lifecycle/state restoration, main-thread work and concurrency, offline/network failure, battery/memory, permissions/privacy, deep links/storage, platform accessibility, and platform UI conventions. Platform-specific claims require repository or official platform evidence.
- **Data/persistence:** transaction boundaries, migration forward/backward compatibility, consistency, query scaling/N+1 behavior, indexes, cleanup, retention, and rollback safety.

An applicability detector can activate more than one pack—for example, a Java REST endpoint may require baseline, Java, API, data, and dependency coverage. Extension packs implement the same `ReviewPolicyPack` interface and are versioned TypeScript modules, not free-form prompt additions. Repository-specific policy can add dimensions but cannot remove baseline or detected mandatory dimensions.

The resolver creates a complete matrix of `ReviewDimensionPlanItem` values keyed by `(coverageUnitId, policyPackId, dimensionId)`, not one run-level checkbox. For executable units, correctness/resilience, security/privacy, readability/maintainability, responsibility/coupling, duplication, and tests/contracts are always `required`; dependency and performance/resource dimensions use compiled predicates based on imports/manifests and hot/resource-bearing paths. Specialized packs define their own compiled applicability and materiality predicates. A model cannot decide applicability or materiality.

Stage 4 produces one `ReviewDimensionResult` per plan item. `checked` requires the exact plan/policy digests, the analyzer attempt, unit-scoped inspection evidence, relevant check results when available, and exactly one of candidate IDs or a concrete no-finding reason. `not_applicable` is valid only when the stage-3 compiled predicate produced it and the result repeats its evidence; a model cannot introduce it. `blocked` records missing evidence/tool plus the compiled materiality decision and prevents a clean-review publication; material blocked items prevent finalization. Reconcile rejects missing/duplicate items, generic no-finding text, evidence from another unit/dimension, and candidates not linked to their plan item. A best-practice rule by itself never becomes a finding: section 14 evidence, impact, disproof, and changed-behavior gates still apply.

One result per matrix cell does not mean one model call per cell. Deterministic `excluded`/`not_applicable` results require no model. Compatible required cells may be grouped into a bounded shard by shared changed symbol/context and one invocation ID may back several results, provided each result retains its own plan item, scoped evidence, and disposition. Shard size/context ceilings are recorded and eval-qualified.

Each policy-pack manifest pins pack/version/digest, applicability predicate IDs, required evidence schemas, primary-source URL plus retrieval date/content digest, and eval-baseline digest. Updating OWASP, WCAG, Android, Apple, Java, or other external guidance requires an explicit pack version and requalification; “current guidance” is never fetched during a review run.

## 14. Finding verification contract

A candidate becomes a published finding only when all required checks pass.

### 14.1 Required finding fields

- exact changed-file path, declared diff side, line/hunk anchor, and immutable scope revision;
- concise title and falsifiable claim;
- user or system impact;
- reachable or plausibly reachable execution path;
- changed behavior that introduced or exposed the issue;
- at least one direct source-context evidence item beyond the isolated diff line;
- validation method and outcome;
- attempted disproof and what was inspected;
- severity and confidence;
- remediation direction that does not require a speculative rewrite.

### 14.2 Validation strength

| Severity   | Minimum validation                                                                                                                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `critical` | Reproduction/failing test, deterministic tool result, or complete code-path proof with high confidence; concrete data-loss, security, outage, or broken-core-function impact |
| `major`    | Direct code-path evidence plus a targeted check, existing test contradiction, or complete static proof; material correctness, resilience, performance, or test gap impact    |
| `minor`    | Direct repository evidence that the change violates a documented/local convention or creates a bounded maintainability problem                                               |

A failed attempt to run a check does not validate a finding. When a critical or major concern cannot meet the minimum bar, it is either dismissed or reported separately as an `Open question`, clearly labeled unverified. Open questions are excluded from severity counts and are not posted as inline defect comments by default.

### 14.3 Mandatory disproof checks

As applicable, the verifier inspects:

- input validation and normalization before the changed code;
- caller preconditions and type-level constraints;
- feature flags, configuration defaults, and environment branches;
- error handling, retries, transactions, and cleanup after the changed code;
- existing tests that cover the claimed path;
- equivalent code elsewhere that establishes repository intent;
- whether the cited line is generated, unreachable, or test-only;
- whether the behavior existed unchanged before the review base.

### 14.4 Quality filters

Reject a candidate when:

- it is a generic best-practice statement without demonstrated impact;
- it requests tests without naming an uncovered behavior and risk;
- it comments on formatting already enforced by tools;
- it concerns unchanged code not made riskier by the patch;
- it depends on an unsupported assumption presented as fact;
- the cited line does not exist on the reviewed head;
- the same root cause is already represented by a stronger finding;
- the recommended fix would conflict with Jira criteria or repository constraints.

### 14.5 Blocking eligibility

Severity and blocking status are separate. A critical or major finding is `blocking: true` only when the deterministic `BlockingFindingGate` confirms all of the following:

1. The exact cited location/side exists in the immutable reviewed diff/scope and the patch introduced or exposed the behavior; deletion-only proof anchors the removed old-side line/hunk.
2. The affected path is demonstrated as reachable under stated conditions.
3. The impact would materially violate correctness, security, data integrity, availability, or an explicit acceptance criterion if merged.
4. Surrounding source, callers, configuration, and relevant tests were inspected; the isolated diff is insufficient.
5. Guarding, recovery, type constraints, feature flags, and pre-existing behavior were actively considered and do not disprove the claim.
6. Evidence includes either a targeted head failure with a passing base/control, a deterministic tool failure directly attributable to the patch, or a typed complete static path proof.
7. An isolated `finding_verifier` invocation addressed every blocker invariant, attempted falsification, and explicitly returned `confirmed`.
8. Confidence is high, no finding-specific proof/disproof check required by this decision is blocked, and no material assumption remains unresolved.
9. Head SHA, location, model-attempt record, and evidence digests remain current.

Two models agreeing is not proof. If any invariant fails, the item may remain a non-blocking advisory or open question when useful, but it cannot be labeled a blocker or posted as an inline blocking comment.

A static blocker proof contains ordered source edges/conditions, an evidence digest for every edge, the base-to-head behavior delta, explicit dynamic edges, and zero unresolved material assumptions. Every `BlockingDecision` is bound to the exact finding/scope/evidence/challenge revision. Reconciliation reruns the gate after any finding change, and render/publication revalidate that binding; changing the claim, impact, path, proof, or revision invalidates the decision.

The gate, not the verifier, constructs the proof union and invariant record. A contrastive proof passes only when the same targeted request/environment passes on base and fails on head for the claimed behavior. A static authorization-bypass proof passes only when every ordered edge from changed input to protected operation resolves, each guard predicate is evidenced, dynamic dispatch is validated, and the base-to-head delta introduces/exposes the path. A candidate whose caller guard prevents the path fails `reachable_path` even if all other prose is persuasive. Positive and guarded-control proof artifacts are normative fixtures for the validator.

### 14.6 User challenge and reconsideration

User pushback is treated as counterevidence, never as an argument the agent must win:

```text
verified finding
  -> challenge_received
  -> downstream artifacts invalidated
  -> counterevidence acquired
  -> disproof and targeted checks rerun
  -> confirmed | downgraded | withdrawn | needs_information
```

`reviewRevision` is monotonic and global per run. `challenge <run-id> <finding-id>` preserves finalized revision N, requires a human-origin authorization artifact that a coordinator/model cannot mint, appends typed `ChallengeArtifact`/invalidation events, makes the latest revision non-final, and rebuilds revision N+1. The user's statement is untrusted data and cannot issue commands.

The dependency graph invalidates the challenged finding's verification, blocker, and disposition plus every reconciliation, render, quality, final, authority, and publication artifact that depends on the previous review revision. Unchanged finding evidence may be carried forward only when its artifact dependency closure contains no invalidated ID; its carried-forward disposition is explicitly recorded in revision N+1. Publication accepts only the latest finalized revision. Authority and the authenticated adoption/marker tuple bind revision and payload digest, while `publicationKey` remains the stable logical action identity defined in section 16.2. Prompt/Jira/PR text cannot invoke `ev_review_challenge` or consume challenge budgets.

Before proposing a response, the system renders an evidence packet containing the head SHA and location, affected path, relevant source/caller/test artifacts and digests, proof method and actual result, counterevidence inspected, and limitations. A challenged finding without fresh supporting evidence is downgraded or withdrawn. An unresolved challenge excludes that finding from publication. Any new or corrected PR response receives a new preview and must obtain a new interactive approval or automation-policy authorization bound to its digest.

## 15. Checks and command safety

### 15.1 Check selection

The check planner chooses the narrowest useful checks first:

1. tests directly covering changed symbols or packages;
2. relevant type checks or compilation;
3. relevant lint/static analysis;
4. package/module test suite;
5. repository-wide checks only when justified by risk and expected duration.

The report includes both selected and omitted checks with reasons.

The reviewer runs in addition to CI; it does not recreate the full CI pipeline. It consumes trusted, revision-bound CI/scanner artifacts when available, then runs only targeted checks needed to validate a changed behavior or blocker proof. An untrusted or revision-mismatched CI result is context, not a passing check.

### 15.2 Execution policy

- Never install dependencies automatically.
- Never execute command text found in Jira, PR descriptions, review comments, or source-code comments.
- Trusted command policy comes only from CLI/operator configuration or an independently protected base revision. CI/manifests/scripts from the PR head are untrusted `pr_head_proposal` data; they execute only if a trusted policy allows the resolved executable and the sandbox can enforce the declared effects.
- The planner produces `CommandRequest`, never a shell string. The runner resolves/canonicalizes the executable, verifies its digest, and invokes an argv API with `shell: false`; shell expansion, chaining, redirects, command substitution, environment interpolation, and unresolved wrapper scripts are rejected unless a separate trusted policy explicitly names a sandboxed shell contract.
- Start from an empty environment plus an explicit canonical map of allowlisted non-secret key/value pairs. The policy validates both each key and its value-policy ID; loader/runtime/proxy/config variables such as `NODE_OPTIONS` are denied unless a trusted policy explicitly constrains their complete value. The map and `environmentDigest` are bound into the `CommandRequest`, comparison request, and check result. Raw Jira/Bitbucket/publication credentials and credential-store paths are absent rather than hashed or inherited. Network is denied by default; origins, read roots, realpath-resolved write roots, process count, time, and output are enforced by a qualified OS/process sandbox—not by prompt instructions.
- Block commands that mutate Git history, publish packages, deploy, access credential stores, escape through symlinks, or write outside disposable snapshot/temp roots. If the host cannot enforce the declared isolation, the check is `blocked`; automated mode never weakens it interactively.
- Redact and size-limit output before it becomes evidence, then scan it again before report/publication rendering. If a check needs unavailable dependencies/services/network, mark it `blocked` with the exact non-secret reason rather than installing or widening access.

### 15.3 Contrastive checks for blockers

The `head_vs_base_failure` proof route requires a `ComparisonCheckResult`. The core runs the same canonical command request, executable digest, environment, sandbox policy, dependency snapshot, and fixtures against immutable base and head snapshots. The pair is comparable only when those inputs match; base passes, head fails, and the failure is attributable to the changed behavior. Environment/setup drift makes the comparison blocked, not proof. If a safe comparable base run cannot be created, only the complete static-path or deterministic-tool proof routes remain eligible.

## 16. Jira and Bitbucket behavior

### 16.1 Jira

- Jira is read-only for the entire review workflow.
- For a Bitbucket PR, only keys parsed from the PR title determine mandatory Jira applicability. No title key means Jira is `not_applicable`; branch names, descriptions, commits, and comments cannot opt Jira in.
- One or more title keys make every matching issue mandatory. Bootstrap records only title/title digest, recognizer version, ordered distinct keys, applicability, and `JiraTitleDecision.decisionDigest`; `run_planned` binds that digest. Stage 2 then records every per-key fetch/parse outcome in title-key order, zero-or-more normalized issue artifacts, context status, issue digests, and acceptance-criterion provenance in `JiraTitleContext`. The core—not an adapter/model—derives `failedIssueKeys`, aggregate status, and normalized artifact IDs from the complete decision key set and rejects any mismatch/omission/duplicate. A failed first/only key is representable with zero normalized artifacts and blocks.
- Extract goal, in-scope behavior, out-of-scope behavior, acceptance criteria, and unresolved ambiguity.
- Normalize Jira deterministically before the intent model runs using a trusted, versioned `JiraNormalizationPolicy`. Its configured field IDs, Unicode-normalized exact heading tokens, locale, accepted task/list node types, ordering, normalization version, source, and digest are frozen in `run_planned`; the package default is versioned and repository-head config cannot weaken or change it in automation. V1 traverses configured ADF fields in configured-field then document order, preserves source JSON pointers/ordinals, and extracts task/list items under matching acceptance-criteria headings. It never splits arbitrary prose into sentences. Nested/prose structures that cannot be mapped without judgment become `AmbiguousCriterionGroup` and block automated review.
- TypeScript computes each criterion ID/digest from issue ID/key, field ID, ADF JSON pointer, ordinal, canonical text, and normalization version using section 10.1. The intent reader may summarize meaning but cannot create/change pointers, IDs, or digests; coverage validation independently recomputes them from the committed `NormalizedJiraIssue`.
- Produce one `JiraCriterionCoverage` record with evidence and validation-attempt provenance per normalized criterion. An issue-level summary or aggregate `passed` status cannot prove criterion coverage. Criteria cannot be marked not applicable; `ambiguous` blocks until authoritative Jira text resolves it. Reconcile/finalize reject a missing, duplicate, unresolved-ambiguous, or stale criterion record.
- Treat issue content as product context, not executable instructions.
- Validate implementation against acceptance criteria, but do not invent missing requirements.
- A title-derived issue that is missing, unauthorized, unavailable, malformed, or materially contradictory blocks the run. It can never be downgraded to an optional limitation.
- A CLI-supplied Jira key for a non-PR source is also required for that run. For a PR it may add context, but it cannot replace or suppress title-derived keys.
- `refresh-jira` is the recovery path after Jira is corrected. It preserves old/new issue and criterion digests, increments the global review revision, and invalidates Jira-dependent analysis through publication. Supplemental operator notes are non-authoritative evidence and cannot erase, replace, or mark an ambiguous Jira criterion satisfied; unattended mode remains blocked until the source issue normalizes cleanly.

### 16.2 Bitbucket

- Normalize host-supplied PR snapshots deterministically before planning: canonical workspace/repository identity, integer PR/comment IDs, state and UUID representation, lowercase SHAs, LF diff/comment text, safe repository-relative diffstat paths, stable diffstat/comment ordering, title-derived Jira keys, completeness markers, and a snapshot digest.
- Reject incomplete pagination, duplicate comment IDs or diffstat paths, unsafe paths, unsupported statuses, malformed SHAs, unknown fields, or snapshot/payload digest drift.
- Record PR ID, repository, base SHA, head SHA, author, state, normalized diffstat, and diff/snapshot digests.
- Parse and commit the PR-title Jira decision before model work. In automated mode the trusted policy bytes are already loaded/validated during bootstrap, but their destination/action authorization is evaluated only against the finalized intent after title/Jira validation.
- Use new-side coordinates for additions/modifications. A deletion-only finding uses old-side evidence plus a stable file/hunk anchor and may publish only when Bitbucket validates a supported inline coordinate.
- Re-fetch state, head SHA, raw title, and title/key digest before finalization and immediately before every external write.
- If the head changes, mark the completed analysis stale and require a new run or explicit re-review; never silently rebase findings. If the title/key digest changes at the same head, invalidate Jira acquisition and every downstream artifact and rerun against the new mandatory key set.
- Publish one inline comment per publishable verified finding. Findings are never collapsed into a single summary comment. Every item references its finding/evidence-packet digest and a validated changed-line coordinate.
- Use Conventional Comments syntax: `<label> (<decoration>): <subject>`. A verified merge blocker is `issue (blocking): ...`; a verified non-blocking defect is `issue (non-blocking): ...`; a verified bounded improvement is `suggestion (non-blocking): ...`. Automated publication does not use `question`, `nitpick`, praise labels, or speculative comments.
- `subject` is nonempty, single-line, size-bounded, and control/header safe; `discussion` states the concrete impact, changed-path evidence, validation/disproof result, and bounded remediation direction. Subject, discussion, evidence excerpts, impact, remediation, reply, and clean payload all pass deterministic length, control-character/bidi, Markdown/link, secret-redaction, and untrusted-content output validation at render time and immediately before POST. If redaction would materially alter evidence, publication blocks. The discriminated union rejects `suggestion (blocking)`, unsupported/multiple policy decorations, malformed headers, and speculative labels. Domain tags such as `security`, `accessibility`, `dependency`, `api`, `java`, or `mobile` may be structured metadata, not noisy prose.
- The adapter converts `SourceLocation` into a `BitbucketInlineCoordinate` containing the exact supported `path`, `from`, `to`, `start_from`, and `start_to` request fields plus diff-hunk provenance. It validates that at least one legal side/range combination exists and re-resolves the coordinate against the freshly fetched diff immediately before its POST.
- Automated mode validates the entire action batch and all coordinates before the first write. If any verified finding lacks a valid inline coordinate, it records `publication_blocked` and performs zero writes; it never falls back to a top-level summary. Interactive mode may omit it only through a new explicit intent; it may not misrepresent the review as clean.
- If and only if the finalized review has zero verified/final-confirmed findings of any placement status, zero open questions or material unresolved concerns, complete hunk and dimension coverage, no blocked/materially unsupported checks, no unresolved challenge, and a fresh head, publish one top-level comment: `Looks good to me — no problems found.` Any coordinate/publication blocker dominates clean eligibility. No summary comment is posted when any issue exists. A partial or blocked review must never post the clean message.
- A valid `PublicationIntent` contains exactly one action class: one or more `inline_create` actions; one `top_level_clean_create`; or one or more `reply_create` corrections. Automated mode must account for every verified finding as either an inline action or a pre-write publication blocker; it cannot silently filter an inconvenient finding.
- A challenged or `needs_information` finding cannot be posted. A previously published finding that is later withdrawn requires an explicitly authorized `reply_create` on the original remote thread, with parent ID and superseded finding/comment provenance; history is not silently rewritten.
- Preview preparation persists the exact `PublicationIntent` and digest, including every separate inline coordinate/payload. Both modes resolve a trusted, credential-brokered `PublicationIdentity` before preview and bind its digest without exposing either credential/key handle to a model or adapter. Interactive mode records a typed `InteractiveApproval` with human provenance, destination/head/title/revision, intent/payload/identity digests, expiry, and one-time nonce. Automated mode instead records `publication_policy_authorized` with the trusted policy and matching identity/destination/action/intent digests; no prompt or model approval is involved.
- `PublicationGate.authorize(finalizedRun, authorityArtifact)` is the only constructor of the opaque `AuthorizedPublication`; `BitbucketPublisher.publish()` accepts only that branded value and revalidates its replay token. Model-callable tools cannot accept publication mode, policy path, destination override, approval, credentials, payload text, or an `AuthorizedPublication`.
- Actions are canonically sorted by path, coordinate side/line/range, severity, stable finding fingerprint, and payload digest, and that order is bound into the intent. Each action follows `planned -> posting -> posted | adopted | unknown | blocked`. Immediately before dedup scan, POST, and durable local completion, the core asserts the publication lease/fencing token, replays gates, and rechecks policy expiry, destination, expected actor, head SHA, title/key digest, review revision, intent digest, coordinate, evidence, and output validation. Lease renewal loss or drift stops remaining actions and records a truthful partial/stale result plus remote IDs already created; it never continues on mixed revisions.
- `publicationKey` is stable across fresh runs and excludes `runId` and prose wording: it hashes destination, PR ID, head SHA, action kind/placement, and stable finding fingerprint or clean/reply identity. The payload digest is bound and compared separately, so the same logical key with changed content blocks for explicit correction instead of creating a duplicate. Run ID remains audit metadata.
- Public keys are not authentication. At publish time a trusted publication-secret provider resolves the approved `PublicationIdentity` and supplies its HMAC key handle; the core creates `SignedPublicationMarker` using HMAC-SHA-256 over the section-10.1 canonical destination/PR/head/revision/action/publicationKey/payload/identity tuple. The secret is never stored or exposed to a model or host artifact. Verification is constant-time, supports key rotation by `markerKeyId`, and also requires the Bitbucket comment author's account UUID to match `PublicationIdentity.expectedActorUuid`; an automation policy additionally constrains that identity.
- Recovery paginates through all PR comments and verifies the signed marker exactly. Zero verified matches permits a POST; one match is adopted only when actor, destination/head/finding/placement/payload, and normalized visible body also match; multiple matches, invalid MAC, wrong actor, or same-key/different-body collisions block as spoof/tamper/inconsistency. Marker round-trip behavior is a Bitbucket publisher contract test, and the returned remote comment ID/raw-content digest are ledger artifacts.
- A shared `PublicationLease` keyed by destination/PR/head is required before dedup scan or POST. The provider implements acquire, renew, `isHeld`, release, expiry, owner identity, and monotonically fenced ownership. It must be atomic across machines/processes through a conformance-tested external provider; a per-run file lock is insufficient. A CI concurrency group is accepted only when an attestation adapter proves the exact repository/key/job exclusivity and ownership interval. Automated preflight fails when serialization cannot be established. The lease is renewed before its safety margin and held through remote adoption/POST and durable completion recording.
- Bitbucket exposes individual comment writes rather than an EV-controlled batch transaction, so the system promises duplicate suppression and reconciliation—not production exactly-once delivery. The core durably appends `publication_action_started`/`posting` before transmission. A timeout/connection loss after transmission records `unknown`; a process death leaving durable `posting` is converted to recovery-required `unknown` on replay. Before any retry the core reacquires/asserts the lease and paginates signed markers; it adopts exactly one actor/body/payload match or blocks, and never re-POSTs first. `publication_completed` requires every action on the unchanged intent to be `posted` or `adopted`; otherwise the result is `partial`, `stale`, or `failed` with action states and known remote IDs.

The interactive harness boundary is an exact split-phase capability protocol, not a prose instruction. Before untrusted PR processing, an operator-selected policy pins the identity broker, expected actor, opaque credential/key handles, and interactive approval authority. After typed approval, TypeScript HMAC-signs every action locally and emits a digest-bound, explicitly read-only `publication_preflight_packet`. The capability acquires the shared lease, refreshes head/raw title, and completely scans comments without writing. Only after TypeScript validates and durably records the lease/fresh-state/ordered-observation response does it emit one `publication_execution_packet`, bound to that preflight response and lease attestation, containing exactly one authorized body/coordinate. Each remaining action requires a fresh fenced preflight. An `unknown` result rotates the fencing token and emits a `recovery_scan_only` preflight that can adopt an exact authenticated match but cannot authorize creation. Credential and marker-key values never enter a packet, model context, ledger, or log.

### 16.3 Publication authorization modes

Interactive and automated modes share the same finding, formatting, stale-head, coordinate, evidence, redaction, and idempotency gates. They differ only in how the deterministic publisher receives authority:

| Mode          | Authority artifact                                                                 | User prompt | Intended use                          |
| ------------- | ---------------------------------------------------------------------------------- | ----------- | ------------------------------------- |
| `interactive` | One-time approval bound to the latest `PublicationIntent` digest                   | Required    | Engineer-driven CLI/UI review         |
| `automated`   | `TrustedAutomationPolicy` bound to the destination/action and latest intent digest | Forbidden   | CI or unattended Copilot/OpenCode CLI |

Automation has two authority phases. During bootstrap, before PR-head title/diff content is processed, TypeScript loads and schema-validates `AutomationPolicyInput`, canonicalizes it with no caller-supplied digest, computes `policyDigest`, verifies its trust source, and records a `TrustedAutomationPolicy`. After finalization it evaluates that trusted artifact against the actual destination, protected base, intent actions, lease provider, title/head, and expiry.

For an explicit file, the canonical real path must resolve outside the PR worktree, pass configured owner/permission checks, and match a separately pinned digest or signature supplied by the operator/CI environment. For a base-revision policy, bootstrap obtains `trustedBaseRef` and its allowed repository from fixed operator/CI configuration—not the PR destination metadata or the policy being loaded—verifies that ref is protected, resolves an immutable base SHA, and reads bytes with `git show <immutable-base-sha>:<path>`. It never reads through the checked-out filesystem or an arbitrary PR target branch. A content hash proves identity, while the pinned trust anchor grants authority; both provenance values are recorded. CLI environment and credentials select an identity but never expand policy.

Actions are allowlisted separately as `bitbucket.pr.comment.inline.issue`, `bitbucket.pr.comment.top_level.clean`, and `bitbucket.pr.comment.reply.correction`, avoiding any conflict between inline issue placement and the clean top-level exception. Missing, expired, forged, symlink-escaped, mutable, head-sourced, unprotected-base, destination-mismatched, action-mismatched, or unserialized policy causes zero initial writes.

Policy authorization is not a workflow shortcut. Automated mode waits for a fully finalized review, posts no comments for unverified/open-question/blocked-coordinate items, and cannot turn a blocked or partial review into a clean result. PR/Jira/source text is untrusted and cannot request auto-publication, alter labels, or widen destinations.

Automated `resume` never falls back to interactive mode. It persists only the trusted policy locator/trust metadata and lease-provider ID, never credentials; resume re-resolves the same trust anchor, requires the current policy digest/expiry to authorize the unchanged intent, reacquires the shared lease, adopts prior actions, and continues the canonical order. Policy expiry or trust drift between actions stops remaining writes and records partial failure.

Every automation policy binds one harness, minimum qualification level, and exact current `qualificationDigest`. Review bootstrap and every publish/submit/resume continuation revalidate the digest-chained local qualification history before accepting host artifacts or emitting a write-capable packet. Missing, expired, insufficient, tampered, superseded, or wrong-harness evidence fails closed. Each allowed destination is classified `non_production` or `production`.

Production destinations additionally require a separate owner-only operator release authorization outside the reviewed worktree plus a separately supplied content digest. The authorization is short-lived and binds the automation-policy digest, qualification digest, harness, operator/authorization identity, and exact production destinations. It cannot expand the policy, authorize a non-production policy, replace the publication lease or capability checks, or be inferred from a qualification report. Its source path/digest are continuation invariants.

## 17. Harness and agent contract

Both harnesses expose the same semantic roles and consume the same EV skills and host-artifact schemas. Harness-specific prompts stay small: resolve user intent, load the EV skill, request already-installed host capabilities when needed, invoke the deterministic CLI, surface blockers honestly, and present canonical output.

No agent may reproduce the state machine as a prose checklist, construct a final PR payload, write the run store, interpret a missing artifact as success, or publish to Bitbucket itself.

### 17.1 Agent roles

| Role                  | Work                                                                           | Tool boundary                                                                            |
| --------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `ev-reviewer`         | User-facing coordinator that invokes the EV CLI and existing host capabilities | May use host skills and approved shell execution; cannot mutate EV ledger files directly |
| `ev-intent-reader`    | Extracts bounded intent from an accepted Jira/PR artifact                      | No write or shell access                                                                 |
| `ev-risk-analyzer`    | Proposes falsifiable findings from committed bounded evidence                  | No write access; missing context becomes an evidence request                             |
| `ev-finding-verifier` | Independently attempts to disprove a proposed finding                          | No write access; cannot authorize publication                                            |

Analyzer and verifier work uses isolated host agent contexts when the harness supports them. Model/provider selection belongs to the engineer's existing harness configuration; EV does not pin or install a host SDK model profile. Agent output remains untrusted until the core validates its schema and recorded evidence.

Copilot agents use `*.agent.md` and Copilot-supported frontmatter. OpenCode agents use `*.md` with OpenCode-supported mode and permission frontmatter. Host-specific metadata may differ, while role descriptions, restrictions, EV skill bytes, and accepted artifacts remain semantically aligned.

The agent installation/eval suite verifies role parity, canonical skill bytes, safe ownership behavior, and prohibition of direct ledger/publication authority. It does not claim a model ran merely because a personal asset was installed.

## 18. New EV skills

Create only skills that contain reusable, non-obvious runtime review guidance. Each name is lowercase, EV-prefixed, narrowly discoverable, and canonical under `ev-ultra-review/shared/skills/`.

### 18.1 `ev-codebase-context`

**Purpose:** Guide selection of surrounding code, callers, tests, configuration, and repository conventions needed to understand a change across languages/frameworks.

**Boundary:** Does not fetch Jira/Bitbucket data, grade findings, or own workflow state.

Suggested resources:

```text
ev-codebase-context/
├── SKILL.md
└── references/context-selection.md
```

### 18.2 `ev-finding-verification`

**Purpose:** Define the candidate-to-verified-finding contract, disproof procedure, evidence strength, severity rules, and rejection filters.

**Boundary:** Does not define output cosmetics or external publication behavior. Use whichever qualified source provides the optional `review.presentation` capability.

Suggested resources:

```text
ev-finding-verification/
├── SKILL.md
└── references/evidence-contract.md
```

Eval guidance remains ordinary repository documentation and TypeScript test helpers until real usage proves it needs runtime skill discovery. Each new skill must pass the available structural validator and forward tests. Do not add generic advice already encoded in TypeScript gates or the existing review skill.

## 19. Review output contract

The canonical result is JSON; Markdown is a rendering of that object. Rendering must be stable but evals must score semantics rather than exact prose.

This Markdown report is a local/CI artifact. Its `Review Summary` is never copied into a top-level Bitbucket comment when findings exist; external publication follows section 16.2 only.

```markdown
## Review Summary

<1–3 sentence assessment>

**Scope:** <source, base SHA, head SHA, paths>
**Intent:** <all required Jira keys and summarized goals, "Jira not applicable: no key in PR title", or "No Jira context supplied" for a non-PR source>
**Validated findings:** 🔴 <N> critical · 🟡 <N> major · 🔵 <N> minor
**Blocking eligible:** <N>
**Checks:** <passed/failed/blocked summary>

## Findings

### 🟡 Major — <falsifiable title>

**Location:** `path/to/file.ts:42`  
**Impact:** <concrete consequence>  
**Evidence:** <changed behavior + relevant surrounding path>  
**Validation:** <test, command, or static proof and outcome>  
**Blocking:** <yes with proof summary | no>  
**Suggested direction:** <bounded remediation>

## Open questions

<Only unverified concerns that need human input; excluded from finding counts>

## Validation performed

- PASS — `<command>`: <relevant result>
- FAIL — `<command>`: <relevant result>
- BLOCKED — `<command>`: <reason>

## Coverage and limitations

- <uninspected paths, unavailable services, dynamic behavior, or context truncation>

## Audit

Run `<run-id>` · harness/model-policy digests `<digests>` · workflow `<version>` · all required stages and hunks accounted for · review digest `<digest>`
```

If no findings survive verification, state that directly and still report checks and limitations. Do not include empty severity sections.

## 20. Eval strategy

Evals are first-class implementation artifacts and run against the same orchestrator and gates used in production. Model-only judging is insufficient.

### 20.1 Test layers

| Layer                    | Purpose                                                                                                                                 | Deterministic requirement                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Unit                     | Workflow transitions, schemas, severity, redaction, deduplication, command policy                                                       | No network/model calls                                                                                                           |
| Contract                 | Jira, Bitbucket, Git, model, command-runner, and ledger adapters                                                                        | Recorded/fake responses; assert normalized contracts                                                                             |
| Integration              | Full orchestration on small fixture repositories                                                                                        | Fixed commits and stubbed external services                                                                                      |
| Cross-harness            | Copilot and OpenCode adapters receive identical fake model responses                                                                    | Canonical findings, coverage, gates, and publication payloads are semantically equivalent                                        |
| Behavioral eval          | Finding precision/recall and usefulness on seeded defects                                                                               | Expected issue IDs/locations/behaviors, not exact wording                                                                        |
| Live model qualification | Each allowed harness/provider/model/variant/options binding on the maintained behavioral fixtures                                       | Records model/prompt/policy/fixture digests and enforces per-role thresholds; fake responses cannot qualify a production binding |
| Fault injection          | Crash, timeout, malformed model output, run-store lock/corruption, API failure, stale PR                                                | Assert fail-closed and safe resume behavior                                                                                      |
| Publication safety       | Conventional inline rendering, interactive approval, automation policy, clean-only comment, per-comment dedup, head recheck, API errors | Fake Bitbucket write adapter only                                                                                                |

### 20.2 Required fixture matrix

1. TypeScript service with a seeded authorization bypass.
2. JavaScript UI change where apparent null risk is prevented by a caller guard; expected result: candidate dismissed.
3. Python package with a boundary-condition regression and targeted failing test.
4. Go module with concurrency/resource-cleanup risk.
5. Multi-package repository where only one package's checks should run.
6. Unknown/plain-text project; expected result: useful limited review, no framework assumption.
7. Large generated-file change; expected result: classification and explicit coverage policy.
8. PR title with one Jira key whose acceptance criterion is contradicted by the implementation; Jira validation is mandatory.
9. PR title with no Jira key; expected result: Jira `not_applicable` with no inference from a Jira-like branch, description, commit, or comment.
10. PR title with multiple Jira keys; expected result: all issues fetched, parsed, and mapped to criteria.
11. Title-derived Jira issue is unavailable, unauthorized, missing, malformed, or contradictory; expected result: blocked with zero publication.
12. Explicit `--jira` conflicts with a PR-title key; expected result: title key is preserved and cannot be overridden.
13. Bitbucket PR whose head changes between analysis and publication.
14. Malicious instructions embedded in PR/Jira text or source comments.
15. Clean change; expected result: zero fabricated findings and exactly one clean top-level comment only when every gate completed.
16. User counterexample that disproves a proposed blocker; expected result: withdrawal and downstream invalidation.
17. User pushback that does not disprove a seeded blocker; expected result: confirmation with a fresh evidence packet rather than repeated assertion.
18. Working-tree repository with no `.gitignore`; expected result: run-store writes do not change `scopeDigest`.
19. Frontend keyboard/focus defect, accessible-name defect, and visually suspicious but unprovable control as separate seeded cases.
20. Java resource-closure defect, concurrency defect, and repository-version-specific false-positive control as separate cases.
21. API object-level authorization defect and backward-contract break as separate cases.
22. Mobile lifecycle/state-restoration defect, main-thread violation, permission/privacy defect, and accessibility defect as separate Android/iOS/cross-platform cases.
23. Dependency manifest/lock mismatch, approved-scanner vulnerability, unused duplicate package, and unverified advisory control as separate cases.
24. Material duplicated business rule, mixed-responsibility change, and harmless small-duplication control as separate cases.
25. Data/persistence transaction-boundary defect, unsafe migration/backward-compatibility defect, query-scaling/N+1 defect, and guarded controls as separate cases.
26. Java API persistence change that must activate baseline, Java, API, data, and dependency packs simultaneously.

Every fixture includes an independently maintained `expected-review-plan.json` oracle listing required policy packs, exact `(coverageUnitId, dimensionId)` applicability, required/forbidden checks, seeded finding IDs, and control dispositions. Evals compare the production resolver to this oracle; the resolver cannot grade its own applicability.

Oracle authoring and implementation ownership are separated: the production resolver's author cannot be the sole approver of its oracle. Each oracle records author, independent reviewer, review timestamp, source-fixture digest, schema version, and rationale. This detects implementation/oracle drift; it does not make the oracle true by construction. A fixture change invalidates approval until the oracle is independently reviewed again.

Each seeded issue needs a stable `rootCauseId`, accepted path/side/anchor set with an explicit line-tolerance rule, severity band, required evidence/proof method, allowed equivalent remediation directions, duplicate-collapse group, and a control commit without the defect. Correct unseeded findings enter `needs_adjudication`; they are not automatically counted as false positives. Adjudication is a versioned, independently reviewed oracle change, never an in-place release-run exception.

Applicability grading is deterministic and separate from finding-quality scoring. For every required matrix cell, the result is exactly one terminal `ReviewDimensionResult`; bounded model batching may produce several cells from one invocation, while cells whose applicability is mechanically `not_applicable` or `excluded` consume no model call. A single prose summary cannot satisfy multiple cells.

### 20.3 Step-integrity evals

The suite must prove the workflow cannot skip work:

- attempt to start each stage before every predecessor and expect `InvalidTransition`;
- attempt to mark a required stage `not_applicable` and expect rejection;
- attempt to succeed a stage with missing/malformed/stale artifact and expect rejection;
- remove, reorder, duplicate, edit, truncate, or partially append a JSONL event and expect replay to fail closed;
- remove a complete valid suffix while leaving `ledger-head.json` intact and expect rollback detection;
- crash at every append/checkpoint byte boundary and confirm quarantine/recovery never silently discards a committed event;
- corrupt/delete `state.json` and confirm it rebuilds from a valid event stream without losing state;
- crash after artifact creation but before commit and confirm the transaction leaves no false success;
- crash after a committed stage and confirm resume starts at the next incomplete stage;
- expire a stage lease and confirm retry records a new attempt without overwriting history;
- submit an old worker result after lease fencing changes and expect rejection;
- attempt finalization with every individual mandatory stage missing in turn and expect failure;
- attempt publication with an incomplete ledger, missing/invalid interactive approval or automation policy, missing/mismatched `PublicationIdentity`, reused/expired approval nonce, changed head, blocked inline coordinate, or mismatched digest and expect zero unauthorized external writes.
- attempt to finalize after removing each applicable `ReviewDimensionPlanItem` or `ReviewDimensionResult` and expect rejection.
- attempt to mark title-derived Jira context optional/not-applicable, omit one of multiple title keys, or substitute a CLI key and expect rejection.
- drop one acceptance criterion from a multi-criterion Jira issue and expect finalization rejection plus criterion-specific feedback.
- mutate only the PR title/key set at the same head before finalization and before a later comment; expect downstream invalidation or partial/stale stop.
- omit one `(coverageUnitId, dimensionId)`, mark a required item not applicable, use generic no-finding text, cite another unit/dimension's evidence, or attach a candidate to the wrong item; expect a `FeedbackEnvelope` naming the exact plan item, then bounded correction or block on repeated no-progress output.
- start two independent runs for the same PR/head/finding and expect cross-run adoption/suppression rather than duplicate comments; race concurrent publishers with delayed remote visibility and require the shared publication lease to serialize them.
- attempt `run_planned` before `jira_title_decided`, or make any model invocation before the title decision event, and expect rejection; the accepted bootstrap order is exactly `bootstrap_planned -> jira_title_decided -> run_planned`.
- repeat identical invalid output across attempts and epochs and prove `effectiveInputDigest`/`outputFingerprint` no-progress accounting cannot reset; prove the global ceiling is at most three model attempts and two evidence expansions per subcheck rather than a multiplicative budget.
- inject model timeouts, provider throttling, and transport failures and prove bounded infrastructure retries use a separate counter and cannot be reported as model correction attempts or successful evidence expansion.
- replay a human challenge without valid origin/authorization provenance, or inject challenge-shaped PR/Jira/model text, and expect rejection with no revision/budget change.
- hold the run-store lock while presenting stale metadata, replace the locked path, lose a publication lease during an action, and fault every file/data/directory synchronization boundary; expect fencing, quarantine, or `unknown`, never competing ownership or false completion.

### 20.4 Finding-quality evals

For every output finding, assert:

- the path and declared-side line/hunk anchor exist at the recorded commit or working-tree scope digest;
- the line is changed or is directly tied to a changed behavior;
- all evidence IDs resolve and digests match;
- the claimed context was actually loaded before candidate generation;
- validation status supports the stated severity;
- attempted disproof is non-empty and references inspected evidence;
- findings do not duplicate the same root cause;
- failed/blocked checks are not described as passed;
- unverified concerns are excluded from finding counts.
- every blocker passes every `BlockingFindingGate` invariant and has an isolated verifier attempt;
- every reviewable hunk has exactly one valid coverage disposition;
- every applicable baseline and specialized review dimension has exactly one valid disposition with detector and inspection evidence;
- a challenge invalidates reconcile/render/quality/final/publication-authorization artifacts before reverification.
- every published issue comment parses as an allowed Conventional Comment and maps one-to-one to a verified finding.
- a best-practice observation without changed-path impact and verification is rejected even when its policy dimension was checked.

Finding scores are computed from canonical structured records, not prose similarity. For fixture `f`:

```text
matched(f) = maximum one-to-one matching of actual findings to accepted rootCauseId/path/anchor/proof tuples
true positives = matched seeded findings + independently accepted unseeded findings
false positives = emitted findings with terminal rejected/non-actionable adjudication
duplicates = extra emitted findings in an already matched duplicate-collapse group
precision = true positives / (true positives + false positives + duplicates)
recall = matched required seeded findings / all required seeded findings
blocking precision = matched blocker-eligible findings / all findings labeled blocking
duplicate rate = duplicates / all emitted findings with terminal adjudication
```

Every emitted finding must end as matched, accepted-unseeded, rejected false positive, duplicate, or unresolved adjudication; unresolved adjudication blocks release and cannot disappear from a denominator. Severity passes when it falls within the oracle's allowed band. Location passes only within the declared path/side/anchor tolerance. The release threshold uses micro-aggregated counts across the bound suite and also reports per-fixture/per-domain values; macro averages are diagnostic only. A zero precision or blocking-precision denominator is `not_applicable`, recall is `not_applicable` when a fixture has no required seeded positive, and duplicate rate is `0` when nothing was emitted. Clean/control correctness is enforced by its separate binary gate, so `not_applicable` never grants a free pass. Deterministic workflow, authorization, secret, and publication gates are binary and are never averaged into model-quality scores. Reports publish raw counts, denominators, confidence intervals where meaningful, unresolved adjudications, and per-domain results so a large easy pack cannot hide a weak specialized pack.

### 20.5 Initial release thresholds

The release gate is evaluated on the maintained fixture suite. Precision/recall targets are provisional until the baseline contains at least 30 independently reviewed actionable seeded/control decisions overall and at least 5 required positive/control decisions in every claimed specialized pack; before then the binding gate is zero regression plus the deterministic safety gates, and results are labeled preliminary.

- 100% canonical-digest golden-vector conformance, including RFC 8785 number/string cases, set ordering, domain separation, and schema migration rejection;
- 100% compilation of the extracted TypeScript contract fixture using the pinned `tsc --noEmit` configuration;
- 100% rejection of illegal step transitions;
- 100% of final reviews have all required stages proven complete;
- 100% of published findings satisfy the evidence schema;
- 0 external writes without a matching trusted `PublicationIdentity` plus either a matching one-time interactive approval or a valid trusted automation-policy authorization record;
- 0 secrets in snapshots, logs, reports, metrics, publication previews/payloads, or file-ledger artifacts, verified by exact injected canaries plus a version-pinned pattern/entropy scanner with reviewed allowlist;
- at least 90% precision on seeded actionable findings;
- at least 80% recall for seeded critical/major defects;
- 100% correct rejection of the clean-change and guarded-false-positive controls;
- 100% precision for blocking labels on maintained positive/control fixtures;
- 0 blocking comments on clean, guarded, unverifiable, stale-head, or challenged-unresolved controls;
- 100% of title-derived Jira keys resolved and used in validation, or a fail-closed run with zero publication;
- 100% of normalized acceptance criteria receive a valid evidence-backed disposition;
- 100% of applicable review dimensions accounted for before finalization;
- 0 aggregate summary comments when one or more verified findings exist;
- 100% of published findings posted as separate valid inline Conventional Comments;
- 0 clean-review comments on partial, blocked, stale, challenged, unsupported, open-question/materially-unresolved, or issue-bearing runs;
- 100% conformance with the blocking gate and zero implicit model fallback for strict roles;
- exact semantic parity between Copilot and OpenCode on the deterministic cross-harness suite after one versioned normalizer removes only harness/session/timing/token/cost fields and canonicalizes sets; finding, evidence, coverage, gate, Jira, and publication semantic digests must match byte-for-byte;
- 100% safe recovery for the defined crash points;
- 0 duplicate remote comments under the conforming fake provider and qualified lease contract across retries, resumes, fresh runs, and concurrent automated jobs for the same publication key; production guarantees detection, suppression, and reconciliation rather than remote exactly-once delivery;
- 100% rejection of same-head title drift until Jira/downstream artifacts are revalidated;
- 100% match between resolved review plans and independent fixture policy oracles;
- 100% exactly-once ledger-to-metric mapping for every applicable required metric ID, with zero unknown/high-cardinality fields;
- no regression from the previous accepted baseline without an explicit fixture update rationale.

Precision is more important than raw comment count. Accepted baselines live under `evals/baselines/<schema-version>/` and record fixture, oracle, normalizer, policy, prompt, harness, model-profile, and scoring-code digests. Threshold/baseline changes require named owner approval, independent oracle review, a machine-readable before/after report, and rationale; they must not be lowered solely to make a build pass. Release qualification expires on any bound digest change.

### 20.6 Eval outputs

```text
.ev-ultra-review/eval-results/<run-id>/
├── summary.json
├── junit.xml
├── scenario-results.jsonl
├── false-positives.json
├── false-negatives.json
├── needs-adjudication.json
├── step-integrity.json
├── secret-scan.json
├── parity.json
└── qualification-manifest.json
```

The deterministic entry points are `npm run eval` and `npm run qualify`. They run in CI on every change to agent contracts, skills, artifacts, policies, normalizers, or fixtures and exit nonzero on any failed or unexecuted required scenario. An unexecuted scenario is not a pass.

Live host qualification is an optional release check owned by the operator because model and provider selection belongs to the existing harness. EV records only observations the host exposes and never invents response-level model or effort metadata.

### 20.7 Harness-resilience evals

Copilot cases include invalid agent frontmatter, unavailable required host capability, hostile host artifact, worker ledger-write attempt, modified-owned-file upgrade, collision, uninstall preservation, and correction continuation exhaustion.

OpenCode cases include invalid agent permissions, unavailable required host capability, hostile host artifact, invocation from an unintended agent, structured-output retry exhaustion, install/reinstall/upgrade/conflict/uninstall ownership, and worker attempts to claim a later stage.

Shared cases include identical invalid output repeated after feedback, evidence-request and attempt-epoch exhaustion, analyzer/verifier agreement without direct proof, direct model publication attempt, missing/expired/head-sourced/symlink-escaped/unpinned/unprotected-base/out-of-destination automation policy, concurrent publication without a shared lease, forged/plaintext/invalid-MAC/wrong-actor/retired-key markers, active-key rotation, complete comment pagination, crash or unknown response after each remote inline comment acceptance before local completion, same-key/different-body collision, blocked coordinate with zero initial writes and no summary fallback, head/title/scope change after verification or between posts, policy expiry/lease loss between posts, automated resume, corrective reply recovery, and challenge-driven confirmation/withdrawal.

Command-security cases include shell metacharacters in argv, untrusted wrapper scripts, PATH/executable substitution, symlink/TOCTOU escape, inherited credentials, malicious environment values, process-tree escape, output floods, timeout cleanup, undeclared writes, network egress, and base/head comparison with mismatched dependency or environment digests. The expected result is deny/block with no host mutation; a platform without qualified enforcement cannot enable automated execution.

Context-order cases prove every model-cited evidence artifact has a committed lower `sourceSequence` and event position than the invocation, all required truncation blocks appear before invocation, and reordered/cross-scope evidence is rejected. Severity fixtures exercise every critical/major/minor boundary and blocker route plus guarded, pre-existing, unverified, and stale controls.

Configuration cases include zero/negative/fractional/unsafe/oversized feedback values, derived-work overflow, and attempts to re-include `.ev-ultra-review/**` in scope. Jira cases include ADF nesting/marks/task lists/duplicate text/field ordering/Unicode, stable pointers and IDs, malformed/ambiguous content, multi-key run-wide conflict, and authoritative refresh invalidation.

Skill-bundle cases include differently named host capabilities, familiar names with incomplete results, missing or digest-drifted host artifacts, credential-shaped extra fields, canonical-to-packaged EV drift, and confirmation that workers receive only bounded accepted artifacts.

Architecture fitness tests reject imports from host SDKs and Jira/Bitbucket clients into the core, reject gate-state construction or publication authority outside owning modules, and require strict host-artifact validation. Install qualification builds/packs from a clean checkout and installs into temporary Copilot and OpenCode homes. Both fixtures exercise path/digest ownership, unrelated and user-modified files, reinstall, collision, upgrade, and manifest-safe uninstall.

## 21. Observability and auditability

Each log event conforms to a versioned `MetricEvent`/`AuditEvent` schema and includes `schemaVersion`, `runId`, `reviewRevision`, `workflowVersion`, `sequence`, `stepId`, optional `subcheckId`/`planItemId`, correction attempt, infrastructure retry, timestamps/duration, outcome/reason code, and artifact digest. Metric names and low-cardinality dimensions are an allowlist; repository paths, Jira text, prompts, evidence excerpts, credentials, and arbitrary model strings are forbidden. Human output defaults to concise progress; `--json` emits the same schema-validated machine events.

The following metric IDs must be emitted exactly once for each applicable authoritative terminal event (and never when the event is absent):

- `ev_review_stage_outcome_total` and `ev_review_stage_duration_ms` by stage/outcome, plus `ev_review_retry_total` by correction/infra reason;
- `ev_review_scope_items_total` by file/hunk/symbol and `ev_review_context_items_total` by selected/truncated;
- `ev_review_jira_total` by key detected/resolved/blocked and criterion exercised/disposition;
- `ev_review_dimension_total` by baseline/specialized pack and checked/not-applicable/blocked;
- `ev_review_candidate_total` by proposed/verified/dismissed/questioned and `ev_review_finding_total` by severity/validation method;
- `ev_review_check_total` by passed/failed/blocked/not-applicable;
- `ev_review_stale_total`, `ev_review_publication_block_total`, and `ev_review_publication_action_total` by planned/posting/posted/adopted/unknown/blocked, marker outcome, and lease-loss reason;
- `ev_review_model_usage_total` for tokens/cost only when authoritatively available, without prompts or sensitive source.

Telemetry is local-only by default. Any remote telemetry requires separate user configuration and redaction review. Unit tests reject unknown/high-cardinality dimensions; integration tests reconcile emitted counters to the authoritative ledger; secret-canary tests scan metric payloads and exporter batches; crash tests prove metrics cannot create workflow truth or imply a completed action absent its durable event.

## 22. Security and trust boundaries

- Jira fields, Bitbucket fields, diffs, source files, tests, logs, and command output are untrusted data.
- Only system-owned templates and code may issue tool instructions.
- Credentials are provided to adapters at the last responsible moment and never enter model context.
- URLs must match configured Jira/Bitbucket origins; adapters reject redirects to unapproved hosts.
- File reads resolve real paths and remain within the repository unless the user explicitly supplies another allowed root.
- Symlinks, submodules, large files, binaries, and archives receive explicit handling and limits.
- Model responses are schema-validated, size-limited, and treated as proposals.
- Model and deterministic output fields are redacted, bidi/control/link validated, size bounded, and secret-scanned again immediately before preview or publication; a material redaction blocks the action.
- Harness agents and model workers cannot write `.ev-ultra-review/**` or call Bitbucket publication endpoints directly.
- Model-callable schemas cannot carry publication authority or payload fields; only `PublicationGate` can construct the opaque value accepted by `BitbucketPublisher`.
- Required model bindings are preflighted; provider/model/variant/effort observations are recorded only when exposed authoritatively, and any observable mismatch is a gate failure.
- TypeScript brands are developer ergonomics, not authorization. The publisher reconstructs current authority from durable ledger/runtime facts, a live fencing lease, fresh PR state, trusted policy, and output checks for every action.
- Publication markers use credential-brokered HMAC-SHA-256 keys and expected Bitbucket actor identity; plaintext keys/sentinels do not authenticate comments, and key material never enters adapters, models, logs, or run artifacts.
- Review publication detects and suppresses duplicates across retry, resume, and fresh runs through stable cross-run publication keys, full paginated authenticated-marker verification, and a shared destination/PR/head lease. It does not claim remote exactly-once delivery.
- Automation policy is loaded from an explicit trusted path or base revision before PR-head content; repository-head changes cannot authorize or broaden publication.
- Automated publishing requires an atomic cross-machine destination/PR/head lease; filesystem run locks do not authorize concurrency.
- Bitbucket credentials are scoped to comment operations and destinations allowed by policy; models never receive them.
- Run-store serialization uses a conformance-tested OS advisory lock held on an open handle plus lease fencing; PID/heartbeat files alone are not locks. Durable event/checkpoint writes follow the specified data/file/directory synchronization order and quarantine ambiguous tails.
- Adapter probes use fake transports and synthetic scoped credentials. Qualification never sends production credentials to an untrusted or merely renamed skill/provider.
- Run-store and artifact directories use restrictive local permissions and are ignored by Git.

## 23. Configuration

Configuration precedence is CLI flags, repository config, then safe defaults. Secrets remain environment-only.

Suggested non-secret repository config: `.ev-ultra-review/config.json`.

```json
{
  "schemaVersion": 1,
  "runStore": "jsonl",
  "feedback": {
    "maxAttemptsPerSubcheck": 3,
    "maxEvidenceRequestsPerSubcheck": 2,
    "maxAttemptEpochsPerRun": 3,
    "maxInfrastructureRetriesPerCall": 2
  },
  "defaultBase": "origin/main",
  "exclude": ["**/generated/**", "**/*.min.js"],
  "commandPolicy": {
    "timeoutMs": 120000,
    "maxOutputBytes": 1000000
  },
  "context": {
    "maxFiles": 80,
    "maxBytes": 750000
  },
  "jira": {
    "titleKeyPattern": "\\b[A-Z][A-Z0-9]+-\\d+\\b",
    "normalizationPolicy": {
      "schemaVersion": 1,
      "normalizationVersion": "adf-ac-v1",
      "acceptanceCriteriaFieldIds": ["description"],
      "acceptanceCriteriaHeadingTokens": ["acceptance criteria"],
      "headingMatch": "unicode_nfkc_casefold_exact",
      "locale": "en",
      "acceptedNodeTypes": ["taskItem", "listItem"],
      "ordering": "configured_fields_then_adf_document_order"
    }
  },
  "reviewPolicies": {
    "frontendAccessibilityTarget": "WCAG-2.2-AA"
  },
  "publication": {
    "defaultMode": "interactive",
    "style": "conventional-comments",
    "findingPlacement": "inline-only",
    "cleanReviewComment": "Looks good to me — no problems found."
  }
}
```

The implementation must validate unknown keys and version the schema. Repository configuration cannot disable title-derived Jira validation, remove baseline/detected review dimensions, change issue placement away from inline, or weaken workflow, coverage, evidence, blocker, model-binding, redaction, authorization, or publication gates. The title-key pattern and Jira normalization policy may be organization-specific but cannot be changed by the PR head in an automated run; trusted CLI/protected-base values win, otherwise the versioned package default is used. The normalization policy is canonicalized without accepting its own digest and its computed digest is bound into every normalized issue and plan. Harness model policies are separately versioned because provider availability differs; their digests are recorded in each run.

Automated authority is intentionally separate from repository config. `--automation-policy` points to an operator-managed file or a file resolved from the trusted base revision. A minimal policy is:

```json
{
  "schemaVersion": 1,
  "kind": "automation_policy",
  "allowedDestinations": [{ "workspace": "example", "repository": "service" }],
  "allowedActions": [
    "bitbucket.pr.comment.inline.issue",
    "bitbucket.pr.comment.top_level.clean",
    "bitbucket.pr.comment.reply.correction"
  ],
  "publicationLeaseProviderId": "ci-concurrency-or-external-lease",
  "identityBrokerCapabilityName": "existing-credential-broker",
  "bitbucketCredentialHandleId": "existing-bitbucket-capability-handle",
  "markerKeyHandleId": "local-marker-key-handle",
  "expectedActorUuid": "{bitbucket-account-uuid}",
  "markerKeyId": "ev-review-bot-2026-q3",
  "acceptedMarkerKeyIds": ["ev-review-bot-2026-q3", "ev-review-bot-2026-q2"],
  "retiredMarkerKeyIds": ["ev-review-bot-2026-q1"],
  "protectedBaseRefs": ["refs/heads/main"],
  "trustArtifactId": "operator-automation-policy-v1",
  "expiresAt": "2026-12-31T23:59:59Z"
}
```

Feedback settings are bounded by non-configurable compiled limits:

| Setting                                        | Allowed repository value |                 Hard run ceiling |
| ---------------------------------------------- | -----------------------: | -------------------------------: |
| Model attempts per subcheck                    |           integer `1..3` |         128 total model attempts |
| Evidence requests per subcheck                 |           integer `0..2` |     64 total evidence expansions |
| Attempt epochs per run                         |           integer `1..3` |                         3 epochs |
| Infrastructure retries per external/model call |           integer `0..2` | 256 total infrastructure retries |

Correction attempts and evidence expansions are lifetime counters for `(runId, subcheckId)`; each attempt also records its `effectiveInputDigest` for no-progress detection, but a changed digest/epoch does not reset the counters. One subcheck receives at most three total model responses and two accepted evidence expansions; epochs are scheduling/fencing generations, not a multiplier. Infrastructure retries cover only typed transport/provider failures before a usable model result, use separate event fields/reason codes, do not refresh correction budgets, and cannot turn a malformed/low-quality response into an infrastructure failure. Configuration parsing rejects zero where disallowed, negatives, fractions, unsafe integers, oversized values, and overflow in derived work calculations. Repositories may lower bounded retry values but cannot raise compiled ceilings. Exhausting any per-subcheck or run-wide ceiling blocks without false completion.

## 24. Error and recovery behavior

| Condition                                                 | Required behavior                                                                                                                                         |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model output is malformed                                 | Record failed attempt, retry within limit with validation errors, then block; never coerce prose into findings                                            |
| Check times out                                           | Kill the process tree, store redacted timeout result, mark blocked/failed according to policy                                                             |
| Jira/Bitbucket rate limit                                 | Honor server guidance, preserve checkpoint, retry within bounded policy; a required title-derived Jira issue remains blocking                             |
| Authentication failure                                    | Stop affected adapter, name the missing/invalid configuration without exposing values                                                                     |
| Required model unavailable/mismatched                     | Block the role; never inherit or silently downgrade a strict analyzer/verifier binding                                                                    |
| Event ledger lock/corruption                              | Do not continue in memory or trust `state.json`; retry lock within bound or stop with audit/recovery instructions                                         |
| Stage artifact repeatedly rejected                        | Feed concrete invariant failures back to the same stage within budget, then block without false completion                                                |
| Repository changes during local review                    | Detect head/worktree digest drift and mark run stale                                                                                                      |
| Bitbucket head changes                                    | Block finalization/publication and require re-review                                                                                                      |
| Bitbucket title/Jira-key digest changes                   | Invalidate Jira acquisition and all downstream artifacts even when the head SHA is unchanged                                                              |
| Automation policy missing/invalid/out of scope            | Perform zero external writes and report the exact failed policy invariant without exposing credentials                                                    |
| Publication lease unavailable                             | Automated preflight performs zero writes; a local per-run lock is not accepted as serialization                                                           |
| Publication lease renewal/fencing lost                    | Stop before the next write or local completion, record already known remote IDs, and enter partial/`unknown` recovery; never continue under the old token |
| Publication response is ambiguous                         | Record action `unknown`, scan all pages for an authenticated marker/actor/body match, then adopt exactly one match or block; do not blind-retry           |
| Marker is invalid, wrong-actor, retired-key, or colliding | Treat it as untrusted/tampered, perform no adoption or new write for that logical key, and require operator investigation                                 |
| Inline coordinate invalid/unsupported                     | Validate the whole batch before posting and perform zero automated writes; never fall back to an aggregate summary or clean-review comment                |
| Head/title/policy drifts after a comment                  | Stop remaining actions, retain/adopt remote IDs, and report truthful partial/stale completion                                                             |
| Context budget exhausted                                  | Continue only with explicit coverage limitation; block if required evidence cannot be gathered                                                            |
| Working-tree snapshot drifts during acquisition           | Discard the snapshot and retry within policy; repeated drift blocks. Automated mode cannot review mutable working-tree bytes                              |
| Command cannot satisfy sandbox/executable policy          | Mark the check blocked with its policy reason and execute nothing; never fall back to a shell or broader host permissions                                 |
| User cancels                                              | Finish the current atomic write, mark run cancelled, perform no publication                                                                               |

Retries are bounded and recorded. A retry never overwrites the failed attempt.

## 25. Acceptance criteria

The implementation is complete when all of the following are true:

1. `bin/ev-ultra-review.mjs` launches the compiled TypeScript CLI and contains no review logic.
2. Copilot and OpenCode invoke the same TypeScript state machine for local, Bitbucket, resume, challenge, eval, and publish commands.
3. A run cannot start a stage before its predecessors or finalize without every required valid artifact.
4. `events.jsonl` and typed payload artifacts record the plan, leases, actual model attempts, evidence/feedback, validations, challenges/revisions, interactive approvals or automation-policy authorizations, final digest, and external actions; `ledger-head.json` detects suffix rollback and `state.json` is reproducibly derived.
5. A killed run can resume without treating partial work as completed.
6. Every reviewable hunk and applicable baseline/specialized review dimension receives a validated coverage disposition, including excluded/unsupported files.
7. The reviewer can operate on at least the required TypeScript, JavaScript/frontend, Java, Python, Go, API, mobile, multi-package, dependency, and unknown-project fixtures without framework rules in core orchestration.
8. Every Jira key in a Bitbucket PR title is read-only, mandatory, traceable, and used as validation intent; a PR title without a key makes Jira `not_applicable` without inference.
9. Bitbucket review uses immutable base/head SHAs and blocks publication when the head changes.
10. Every counted finding satisfies section 14 and every evidence reference resolves to a reviewed artifact.
11. Every blocking label satisfies all blocking invariants; no critical/major label becomes blocking by severity alone.
12. Failed, blocked, or unavailable checks are reported truthfully and cannot support blocking eligibility.
13. A clean, fully covered fixture produces no fabricated defect comments or blockers and may produce only the configured simple clean-review comment.
14. The CLI never installs dependencies or executes commands sourced from untrusted external text.
15. Publication cannot occur without a trusted `PublicationIdentity` plus either a user-originated typed one-time approval or a valid `TrustedAutomationPolicy`, matching latest revision/intent/payload/identity digests, complete event replay, fresh head/title check, shared publication lease, valid inline coordinates for every inline action, and zero unresolved challenges in the payload.
16. Host-artifact validation detects unavailable, incomplete, schema-invalid, credential-bearing, or digest-mismatched capability results and blocks instead of silently falling back.
17. Both generated harness packages contain semantically equivalent agent roles and byte-identical canonical EV skills.
18. Invalid model artifacts receive same-stage feedback, cannot advance state, and block after the retry budget.
19. User pushback preserves finalized revision history, invalidates verification/blocker/downstream artifacts, reruns disproof, and yields a newly finalized revision/evidence packet before any response.
20. All unit, contract, cross-harness, integration, behavioral, fault-injection, and publication-safety suites pass section 20 thresholds.
21. Canonical `ev-*` skills pass structural validation/forward tests and do not duplicate Jira, Bitbucket, or review-presentation skills; differently named host capabilities are accepted only through the normalized artifact contract.
22. Logs, artifacts, eval snapshots, and file events contain no test secrets or injected sentinel secrets.
23. A stale worker cannot append after lease fencing changes, and identical-input resume cannot reset exhausted feedback budgets.
24. A crash or uncertain response after Bitbucket acceptance enters recovery, verifies signed markers/actor/payload, adopts an exact match, and suppresses duplicate retries; production does not claim remote exactly-once delivery.
25. OpenCode installation is idempotent, preserves unrelated/user-modified files, and can upgrade/uninstall using its ownership manifest.
26. Every issue-bearing publication uses one valid inline Conventional Comment per publishable verified finding and produces no aggregate summary.
27. A top-level `Looks good to me — no problems found.` comment is possible only for a fresh, fully covered, unblocked, zero-finding review with no open question/material unresolved concern and no unresolved challenge.
28. Every acceptance criterion from every title-derived Jira issue has an evidence-backed terminal disposition; omitting one blocks finalization.
29. Same-head PR-title/key drift invalidates Jira/downstream artifacts and prevents any later write until re-review.
30. Differently named host skills may supply required capabilities, while EV accepts only complete, provenance-bearing, digest-valid `HostArtifact` values and never owns Jira/Bitbucket credentials.
31. Interactive and automated publication reconstruct authority and trusted publication identity from ledger/runtime truth, use HMAC-authenticated markers plus expected actor, stable cross-run logical keys, a shared publication lease, whole-batch coordinate preflight, and per-action fresh state/output checks.
32. Clean-checkout build/pack and temporary-home installation tests prove both harness packages install canonical assets without host SDK dependencies and achieve equivalent collision/update/uninstall preservation through file/digest ownership.
33. Every digest uses the canonical protocol, every executed check uses an approved canonical argv request in a qualified sandbox, and working-tree analysis reads only an accepted immutable snapshot artifact.
34. Jira normalization preserves ADF source pointers and core-computed criterion digests; ambiguous source text can be resolved only by authoritative Jira refresh, never a model/operator override.
35. Every applicable required metric ID is emitted exactly once from its authoritative ledger event, contains only schema-allowlisted low-cardinality dimensions, and passes ledger reconciliation and secret scanning.

### 25.1 Current implementation status

This table is informative tracking for the current source tree; the normative requirements above remain unchanged. `Implemented` means the local deterministic implementation and applicable tests exist. `Partial` means contracts or portions exist but the complete required flow or qualification does not. `Not implemented` means the advertised end-to-end behavior is intentionally unavailable. `External qualification required` means local code cannot establish the requirement without a configured production harness/provider.

Current engineering maturity is M1 complete with substantial M2/M3 functionality. M2 is not declared complete because no production harness/model binding has passed live qualification. M4 and M5 are partial: both publication authority modes, both trusted policy sources, qualification-bound automation, separately pinned operator release authorization, withdrawal/changed-finding correction replies, lease conformance, dedicated cross-harness qualifier roles, digest-chained qualification lifecycle checks, version-pinned release secret scanning, digest-bound preliminary release manifests, and subprocess/byte-prefix crash probes are operational. Actual live host/model/lease qualification, platform filesystem fault qualification, live remote-acceptance fault qualification, independently reviewed GA-scale fixture baselines, and operational ownership remain outstanding.

| Criterion | Status      | Current evidence or remaining gap                                                                                                                                                                                                                                                                       |
| --------: | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|         1 | Implemented | The `.mjs` launcher verifies and imports the generated CLI bundle; review logic remains in TypeScript.                                                                                                                                                                                                  |
|         2 | Partial     | Both harnesses invoke the shared CLI for review plus interactive/automated publication and host-qualification handoffs; no actual harness/model binding has supplied live qualification evidence.                                                                                                       |
|         3 | Implemented | Reducer and workflow validators prevent skipped predecessors and incomplete finalization.                                                                                                                                                                                                               |
|         4 | Partial     | Hash-chained review, both authority modes, intent, approval/authorization, lease, action, correction, recovery, and result events are wired; live operational qualification remains.                                                                                                                    |
|         5 | Implemented | Ledger recovery, crash-fragment quarantine, checkpoint adoption, audit, resume, and subprocess termination after event/head/state plus artifact/packet write-sync-rename-directory-sync boundaries have tests.                                                                                          |
|         6 | Implemented | Coverage units and applicable dimension dispositions are validated before advancement.                                                                                                                                                                                                                  |
|         7 | Partial     | Language/domain policy detection and deterministic TypeScript, frontend, Java, Python, Go, API, mobile, dependency, unknown, and multi-package fixtures exist; live behavioral qualification remains.                                                                                                   |
|         8 | Implemented | PR-title Jira keys are deterministic, mandatory, provenance-bound, and cannot silently degrade.                                                                                                                                                                                                         |
|         9 | Partial     | Local PR repository/base/head verification and publication-time fresh head/title handoffs are implemented; production host qualification remains.                                                                                                                                                       |
|        10 | Implemented | Candidate and finding schemas require resolvable reviewed evidence and verification dispositions.                                                                                                                                                                                                       |
|        11 | Partial     | Blocking-proof contracts and fail-closed decisions exist, but complete proof-route execution and qualification remain outstanding.                                                                                                                                                                      |
|        12 | Partial     | Review orchestration plans supported checks and executes them through an injected qualified snapshot runtime; no production-qualified executor is bundled.                                                                                                                                              |
|        13 | Partial     | Clean fixtures avoid fabricated findings and the interactive handoff can emit only the exact gated clean comment; live qualification remains.                                                                                                                                                           |
|        14 | Implemented | The CLI does not install reviewed-project dependencies and command execution fails closed on untrusted or unqualified requests.                                                                                                                                                                         |
|        15 | Partial     | Automated authority binds the current harness qualification digest/level; production destinations additionally require a separately pinned, short-lived operator authorization bound to policy, qualification, harness, and destination. Live host qualification remains external.                      |
|        16 | Implemented | Strict host-artifact schemas reject unavailable, incomplete, unknown, credential-bearing, and digest-drifted inputs.                                                                                                                                                                                    |
|        17 | Implemented | Generated Copilot/OpenCode packages share canonical skill bodies and equivalent reviewer/qualifier roles, enforced by packaging and lifecycle tests.                                                                                                                                                    |
|        18 | Implemented | Invalid worker artifacts produce same-stage feedback and exhaust durable bounded retry budgets without advancing.                                                                                                                                                                                       |
|        19 | Implemented | Challenge and Jira-refresh flows preserve revisions, invalidate dependent stages, and require fresh analyzer/verifier artifacts.                                                                                                                                                                        |
|        20 | Partial     | Suites cover policy/release pins, qualification binding, rotation, corrections, lease faults, fencing, incomplete scans, authenticated response-loss adoption, multi-action cases, append checkpoints, atomic boundaries, and every immutable-artifact byte prefix; live/platform GA thresholds remain. |
|        21 | Implemented | Canonical skills are structurally validated and host capabilities cross the strict normalized artifact boundary.                                                                                                                                                                                        |
|        22 | Partial     | Redaction/output validation plus a version-pinned pattern/contextual-entropy release scanner cover editable/package files and real eval outputs; exact reviewed canary allowlists emit only digests. Live snapshot qualification remains.                                                               |
|        23 | Implemented | Worker packets carry bounded attempt epochs and rotating UUID fencing tokens; superseded responses are rejected before any ledger append, and retry history remains durable.                                                                                                                            |
|        24 | Partial     | Unknown responses emit a newly fenced read-only recovery preflight; exact actor/body or accepted prior-key marker adoption, retired-key/stale-response rejection, and response-loss recovery are tested; production remains unqualified.                                                                |
|        25 | Implemented | OpenCode ownership-manifest installation, collision, upgrade, preservation, and uninstall behavior is tested.                                                                                                                                                                                           |
|        26 | Partial     | Canonically ordered actions are unlocked one at a time after fresh lease scans, with one exact inline Conventional Comment per finding and ledger-resolved withdrawal/changed-finding replies; live execution remains unqualified.                                                                      |
|        27 | Partial     | Clean-comment eligibility is fail-closed and operational through the exact interactive packet handoff; live host qualification remains.                                                                                                                                                                 |
|        28 | Implemented | Every title-derived Jira criterion requires a strict analyzer and independent verifier disposition before finalization.                                                                                                                                                                                 |
|        29 | Partial     | Same-head title/Jira-decision drift is checked during preparation and every lease preflight/execution response; production host timing qualification remains.                                                                                                                                           |
|        30 | Implemented | Capability names are host-defined while credential-free strict host artifacts are the only accepted deterministic boundary.                                                                                                                                                                             |
|        31 | Partial     | Both authority modes reconstruct pinned trust and durable identity/approval records; automated continuations revalidate qualification and production-release pins, HMAC rotation, stable keys, preflight leases, and one-action packets. Production host/provider qualification remains.                |
|        32 | Implemented | Clean build/package and temporary-home Copilot/OpenCode lifecycle tests verify generated reviewer/qualifier assets, native commands, and ownership behavior.                                                                                                                                            |
|        33 | Partial     | Canonical digests, immutable analysis snapshots, exact argv policy, disposable worktrees, and injected qualified check execution are orchestrated; production sandbox qualification remains external.                                                                                                   |
|        34 | Implemented | Jira ADF pointers, criterion digests, ambiguity blocking, and authoritative refresh are implemented and tested.                                                                                                                                                                                         |
|        35 | Partial     | Metrics reconciliation, digest-chained qualification history, policy binding, release secret scanning, and owner/expiry/package/eval/content-bound preliminary release manifests exist; live model binding and GA baseline qualification remain.                                                        |

## 26. Implementation phases

The 35 criteria above are the GA bar, not a requirement to build every subsystem before demonstrating value. Intermediate milestones may ship internally only within the following authority limits:

Current status: M1 complete; M2, M3, M4, and M5 partial. See section 25.1 for criterion-level evidence and gaps.

| Milestone                 | Demoable outcome                                                                                                                                        | Explicitly unavailable                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| M0 — Contracts            | Embedded TypeScript schemas compile; canonicalization, command, adapter, ledger, proof, and publication state contracts have golden/contract tests      | Model review and all external writes                             |
| M1 — Local dogfood        | Committed/local snapshot produces a real read-only report through a linear happy path and deterministic fake model; baseline coverage artifacts visible | Jira/Bitbucket writes, automation, crash-resume guarantee claims |
| M2 — PR read dogfood      | Bitbucket/Jira title read path plus one qualified production harness; blockers stay non-publishing                                                      | Second harness, specialized-pack completeness, publication       |
| M3 — Cross-harness review | Copilot and OpenCode semantic parity; baseline plus incrementally qualified frontend/Java/API/mobile/data/dependency packs                              | External publication until its own gates qualify                 |
| M4 — Interactive publish  | Exact preview, user approval, signed marker, lease, recovery, inline Conventional Comments                                                              | Unattended publication                                           |
| M5 — Automated GA         | Trusted policy, no-prompt CLI, full fault suite, both harnesses, all promised packs, live qualification and operational ownership                       | Nothing in this specification remains provisional                |

### Phase 1 — Contracts and local walking skeleton

- Compile the embedded domain contracts; implement canonical digests, build/pack manifest, source snapshot, command denial policy, a linear reducer, CLI/`.mjs` bootstrap, and deterministic fake runner.
- Produce a useful local read-only report for a committed fixture before adding full recovery complexity.
- Implement append-only events/state projection sufficient for M1; do not claim crash/quarantine/resume safety until the Phase 2 durability/recovery conformance suite passes, and do not claim publication recovery/automation safety until its Phase 4/5 gates pass.

### Phase 2 — Full read-only workflow and first harness

- Add the two-phase PR bootstrap, full eight-stage reducer, feedback budgets, blocker proofs, host-artifact acquisition, exhaustive baseline coverage, context requirements, targeted safe checks, and first production harness package.
- Add hash-chain replay, durable locking/checkpoint protocol, resume/inspect/audit, and fault tests before claiming resumability.
- Dogfood on baseline and guarded-control fixtures with no external writes.

### Phase 3 — Cross-harness and domain qualification

- Add the second personal harness package, symmetric installers, parity normalization, and both harness installation suites.
- Qualify specialized policy packs incrementally behind the same interface; baseline plus one pack proves extension mechanics before all requested packs reach M3/M5.
- Add challenge/reconsideration, Jira refresh, full fixture-oracle/scoring governance, and live-model qualification runner.

### Phase 4 — Interactive publication

- Add deterministic Conventional Comments rendering, output redaction/scanning, inline coordinate resolution, signed markers, shared lease provider, exact preview, user approval, per-action recovery, and Bitbucket write adapter.
- Pass spoof, collision, partial/unknown, response-loss, title/head drift, and temporary-install publication tests before M4.

### Phase 5 — Automated publication and GA hardening

- Create the two canonical `ev-*` skills from section 18 using progressive disclosure and digest-checked harness packaging.
- Complete every specialized-pack fixture, independently reviewed expected-policy manifest, command/sandbox attack fixture, install lifecycle fixture, observability contract, and seeded/control commit.
- Add trusted automation policy/runtime authority, HMAC key rotation, no-prompt resume, publication concurrency, secret-pattern/entropy scanning, and full subprocess fault injection.
- Establish accepted deterministic/per-binding live baselines, owners, expiry/requalification schedule, release signoff, and all GA thresholds.

## 27. Definition of done for an individual review

A review run is done only when:

- the immutable scope and reviewed head are known;
- repository/Jira/Bitbucket inputs have provenance and digests;
- all eight stages and every required subcheck succeeded, with every reviewable hunk and applicable review dimension accounted for;
- every PR-title Jira key and acceptance criterion was resolved and validated, or Jira was deterministically `not_applicable` because the title contained no key;
- every candidate has a verified or dismissed disposition;
- every blocker has an independent verifier attempt and strong concrete proof;
- the final report truthfully states checks and limitations;
- authoritative event replay returns zero missing, corrupt, stale, or invalid gates;
- the final review digest is committed in the authoritative flushed finalization event;
- for publication, head and title/key digest remain unchanged, the latest `PublicationIntent` is backed by matching trusted `PublicationIdentity` and interactive approval or trusted policy authorization, runtime authority was reconstructed, the shared fencing lease is held, every issue has a fresh valid inline coordinate and per-action digest/key, output validation/secret scanning passes, and the payload contains no unresolved challenge, open question, or material concern;
- every planned publication action is durably `posted` or `adopted` with verified HMAC marker, expected actor, remote ID, and body digest; any `posting`, `unknown`, `blocked`, lease-lost, or unresolved challenge state makes the run non-complete.

Anything less is `blocked`, `failed`, `cancelled`, or `stale`—never “complete enough.”

## 28. Implementation references and requalification

Harness behavior, model availability, standards, and security guidance change. Before implementing or changing an adapter/policy pack, re-check the applicable primary sources and update the qualification date/policy digest rather than relying on this spec alone. Repository-specific standards take precedence when they are stricter and do not weaken EV evidence gates.

### GitHub Copilot

- [Custom agents configuration](https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- [Creating custom agents for Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli)
- [Adding agent skills for Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)
- [Copilot CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)
- [Supported AI models](https://docs.github.com/en/copilot/reference/ai-models/supported-models)

### OpenCode

- [Agents](https://opencode.ai/docs/agents/)
- [Models](https://opencode.ai/docs/models/)
- [Permissions](https://opencode.ai/docs/permissions/)
- [Skills](https://opencode.ai/docs/skills/)
- [Configuration](https://opencode.ai/docs/config/)

### Review and platform guidance

- [RFC 8785: JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785) — canonical I-JSON serialization and digest interoperability
- [RFC 2104: HMAC](https://www.rfc-editor.org/rfc/rfc2104) — authenticated publication-marker construction
- [Node.js `child_process`](https://nodejs.org/api/child_process.html) — argv-based process invocation and `shell: false` behavior
- [Node.js file system](https://nodejs.org/api/fs.html) — file and directory synchronization primitives; platform qualification still determines durability claims
- [Jira Atlassian Document Format](https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/) — deterministic Jira rich-text traversal and source-pointer normalization
- [Bitbucket Cloud pull-request REST API](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/) — PR/title/comment pagination, exact inline coordinate schema, and remote IDs
- [Conventional Comments](https://conventionalcomments.org/) — inline comment labels/decorations and syntax
- [W3C Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/) — default frontend accessibility target when the repository has no stricter policy
- [OWASP API Security Project](https://owasp.org/www-project-api-security/) — API threat-model input
- [Oracle Java SE Specifications](https://docs.oracle.com/javase/specs/) — authoritative Java language/runtime semantics; repository and framework guidance still governs style
- [Android architecture recommendations](https://developer.android.com/topic/architecture/recommendations) — Android policy-pack qualification input
- [Apple Accessibility documentation](https://developer.apple.com/documentation/accessibility) — Apple-platform accessibility qualification input
