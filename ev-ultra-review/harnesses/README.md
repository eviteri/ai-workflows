# Harness integrations

EV is an add-on for an engineer's existing GitHub Copilot CLI or OpenCode installation. It does not install either harness, run a second harness runtime, or own Jira/Bitbucket credentials.

## Canonical versus host-specific files

`shared/skills/` is the only committed source for reusable EV skills. The build copies those identical bytes into both generated personal-install packages.

Agent roles are semantically aligned but their Markdown files are intentionally host-specific:

- `harnesses/copilot/agents/` uses `*.agent.md` files and Copilot frontmatter.
- `harnesses/opencode/agents/` uses `*.md` files and OpenCode `mode`, `steps`, and permission frontmatter.
- `harnesses/opencode/commands/` contains OpenCode-only convenience commands.

Both generated packages have the same conceptual top-level layout:

```text
dist/harnesses/<harness>/
├── install.mjs
├── uninstall.mjs
└── home/
    ├── agents/
    └── skills/
```

OpenCode also receives `commands/ev-review.md` and `commands/ev-qualify.md` as native convenience entry points. Copilot exposes the corresponding `ev-reviewer` and `ev-host-qualifier` user-invocable agents. Structural differences required by a host are packaging details, not divergent workflow implementations.

## Personal installation

- Copilot defaults to `~/.copilot`, producing `~/.copilot/agents` and `~/.copilot/skills`.
- OpenCode defaults to `${XDG_CONFIG_HOME:-~/.config}/opencode`, producing global `agents`, `skills`, and `commands` entries.

Installers use a path/digest ownership manifest. Reinstall is idempotent; unrelated files are never touched; modified or unowned collisions fail unless explicitly forced; uninstall removes only unchanged EV-owned files.

Use the explicit lifecycle shims after building:

```bash
node dist/harnesses/copilot/install.mjs
node dist/harnesses/copilot/uninstall.mjs
node dist/harnesses/opencode/install.mjs
node dist/harnesses/opencode/uninstall.mjs
```

The generated shims delegate to the same compiled ownership implementations as the contributor-facing shims under `harnesses/`; deletion rules are not duplicated.

The `ev-reviewer` agent may use Jira and Bitbucket capabilities already exposed by its host. It invokes the deterministic EV CLI for workflow transitions and ledger writes. The separate `ev-host-qualifier` coordinates bounded capability probes and cannot authorize publication. Prompts and skills improve discovery and behavior, but they are not trusted as proof that a step ran.

Interactive publication uses the same semantic handoff in both harnesses. EV first prepares an exact approved read-only preflight packet; the existing Bitbucket capability owns credentials, shared-lease acquisition, fresh-state/comment pagination, and its credential-free response. EV records that lease before emitting one exact HMAC-signed action packet. The agent cannot create an approval, edit either packet, or retry an ambiguous write; an `unknown` result can continue only through EV's fenced scan-only recovery preflight.

Automated publication uses the same capability packets and safety protocol, replacing the interactive approval with a digest-bound authorization from an owner-only policy outside the reviewed worktree. The policy and its separately stored pin must be loaded before host artifacts and revalidated on every continuation. Harness agents cannot synthesize or broaden that authority. Deployment still requires the host's real Bitbucket capability and a shared lease provider that passes EV's conformance contract.

The same policy may instead be read from a separately pinned path at an exact protected-base Git ref. EV requires that resolved commit to equal the PR base SHA and revalidates the source binding on continuation.

Host qualification is also symmetric. `prepare-host-qualification` creates the short-lived probe request; `ev-host-qualifier` invokes the harness's Jira, Bitbucket, identity-broker, and lease capabilities and returns a strict credential-free response; `submit-host-qualification` distinguishes synthetic contract readiness from non-production live qualification. Valid reports enter a digest-chained lifecycle history with current/due-soon/expired checks. Qualification never grants production authorization.

## References

- [Copilot custom agents](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli)
- [Copilot agent skills](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)
- [OpenCode agents](https://opencode.ai/docs/agents/)
- [OpenCode skills](https://opencode.ai/docs/skills/)
