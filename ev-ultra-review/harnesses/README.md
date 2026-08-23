# Harness integrations

The TypeScript workflow, domain contracts, role semantics, and canonical EV skills are shared. Files inside each harness directory are host adapters and installation artifacts; they are not interchangeable.

## Shared contracts

- `src/domain/harness.ts` defines `HarnessModelRunner` and model-binding attestations.
- `src/orchestrator/` owns workflow state and validation.
- `shared/skills/` is the only committed canonical source for reusable EV skills.
- `build/harness-packager.mjs` injects those skills into both native package layouts.
- `dist/harnesses/` contains generated, installable packages and is never hand-maintained.

## Copilot

`harnesses/copilot/package/` describes the native Copilot CLI plugin root:

- `package/plugin.json` declares agents, generated skills, and hooks.
- `package/agents/*.agent.md` uses Copilot frontmatter such as `tools`, `model`, `reasoningEffort`, `disable-model-invocation`, and `user-invocable`.
- `package/hooks.json` and `package/bin/hook.mjs` implement Copilot lifecycle enforcement.
- `src/` and `install.mjs` remain outside the host package as adapter and installer source.

## OpenCode

`harnesses/opencode/package/.opencode/` describes the native OpenCode project package:

- `package/.opencode/agents/*.md` uses OpenCode `mode`, `hidden`, `steps`, and `permission` fields.
- `package/.opencode/plugins/` contains the OpenCode plugin/tool loader.
- `package/.opencode/commands/` contains the OpenCode command.
- `src/` and `install.mjs` remain outside the host package as adapter and installer source.

Neither source package commits a skill copy. A build stages `shared/skills/` as `dist/harnesses/copilot/package/skills/` and `dist/harnesses/opencode/package/.opencode/skills/`. The Copilot installer gives its generated package root to the plugin manager; the OpenCode installer copies files from its generated `.opencode` tree while recording ownership digests.

The role IDs and behavioral purpose stay aligned across harnesses, but host permissions and metadata are expressed in the format each runtime actually supports.

## Compatibility references

- [Copilot CLI plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- [Copilot custom agents configuration](https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- [OpenCode agents](https://opencode.ai/docs/agents/)
- [OpenCode plugins](https://opencode.ai/docs/plugins/)
- [OpenCode skills](https://opencode.ai/docs/skills/)
- [OpenCode commands](https://opencode.ai/docs/commands/)
