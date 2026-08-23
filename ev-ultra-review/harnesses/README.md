# Harness integrations

The TypeScript workflow, domain contracts, role semantics, and canonical EV skills are shared. Files inside each harness directory are host adapters and installation artifacts; they are not interchangeable.

## Shared contracts

- `src/domain/harness.ts` defines `HarnessModelRunner` and model-binding attestations.
- `src/orchestrator/` owns workflow state and validation.
- `skills/` is the canonical source for reusable EV skills.
- `harnesses/copilot/skills/` contains packaged, drift-tested copies for the Copilot plugin.
- The OpenCode installer copies the same canonical skills into `.opencode/skills/`.

## Copilot

`harnesses/copilot/` is an installable Copilot CLI plugin:

- `plugin.json` declares agents, skills, and hooks.
- `agents/*.agent.md` uses Copilot frontmatter such as `tools`, `model`, `reasoningEffort`, `disable-model-invocation`, and `user-invocable`.
- `hooks.json` and `bin/hook.mjs` implement Copilot lifecycle enforcement.
- `src/` implements the Copilot host bridge.

## OpenCode

`harnesses/opencode/` is an installation template rather than a Copilot-style plugin:

- `template/.opencode/agents/*.md` uses OpenCode `mode`, `hidden`, `steps`, and `permission` fields.
- `template/.opencode/plugins/` contains the OpenCode plugin/tool loader.
- `template/.opencode/commands/` contains the OpenCode command.
- `src/` implements the OpenCode host bridge.

The role IDs and behavioral purpose stay aligned across harnesses, but host permissions and metadata are expressed in the format each runtime actually supports.

## Compatibility references

- [Copilot CLI plugin reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference)
- [Copilot custom agents configuration](https://docs.github.com/en/copilot/reference/custom-agents-configuration)
- [OpenCode agents](https://opencode.ai/docs/agents/)
- [OpenCode plugins](https://opencode.ai/docs/plugins/)
- [OpenCode skills](https://opencode.ai/docs/skills/)
- [OpenCode commands](https://opencode.ai/docs/commands/)
