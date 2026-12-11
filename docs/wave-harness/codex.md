# Codex adapter

Verified against official documentation on 2026-10-22; local CLI: 0.163.0.
Use Python 3.11+ for Codex install/doctor (full TOML validation). Other targets
retain their existing installation and runtime behavior.

## Repository architecture and mapping

| Source | Codex mapping | Shared behavior |
| --- | --- | --- |
| `agents/*.md` + `_partials/reviewer-contract.md` | native `.codex/agents/*.toml`, `developer_instructions` | one implementer and three reviewers; includes expanded once |
| ten `.agents/skills/*/SKILL.md` | native local skill discovery and `$name` | orchestrator, multi-persona review, self/commit/code/readability review, layering, ADR, docstrings, product-docs audit |
| `bin/wave` | same stdlib Python CLI plus `gate` and explicit MCP translation | init/update manifest, doctor, scaffolding, approval hashes and state derivation |
| `templates/wave`, `templates/ledger`, `CURRENT_STATE` | unchanged file-based handoffs | five phases, feature state, boundary/API/performance ledgers |
| `banks` | `docs/wave-harness/banks` | ten question banks and Evidence requirements |
| no source hooks/MCP server declarations | optional explicit MCP import; gate CLI | no hidden runtime services or provider hook event conversion |

The original Codex role renderer already matched the current documented schema:
`name`, `description`, `developer_instructions`. It is retained. No model is pinned.
Claude and Antigravity role renderers are unchanged; their installed skill copies
continue to share the same protocol. The only shared skill edit adds Codex-specific
state checking and fresh-context requirements inside its Codex recipe.

## Installation and commands

From the consuming project's root:

```sh
python3 /path/to/wave-harness/bin/wave init --targets codex
python3 /path/to/wave-harness/bin/wave doctor --targets codex
codex --sandbox workspace-write
```

Ask Codex: `$wave-orchestrator` — start or continue feature `<feature>`, wave W1.
Each of the ten skills is available through `$<skill-name>` or task matching;
Claude slash commands are not portable Codex commands. `wave` remains the same
Python CLI on all three platforms. Put its bin directory on PATH, or use its
absolute path. Installation does not alter your shell or global Codex files.

The adapter installs native `.codex/agents/*.toml`, `.agents/skills/`, question
banks, this guide, and managed sections in root `AGENTS.md` and `.codex/config.toml`.
Existing text outside those sections survives init, update and --force. Locally
edited sections survive normal update; --force replaces only managed sections.
Back up local edits before forcing an update. Malformed TOML or duplicate MCP ids
are rejected before installation. Review `AGENTS.override.md` and nested instructions:
they may shadow root guidance. Restart Codex after changing discovery/config files.
Trust the project through Codex's normal trust flow; the installer never grants trust.

## MCP and permissions

There are no MCP declarations or hooks in the original repository. Nothing is
silently enabled. Import a chosen portable JSON file explicitly:

```sh
python3 /path/to/wave-harness/bin/wave update --targets codex --mcp-config mcp.json
codex mcp list
```

Example `mcp.json` (template only):

```json
{"mcpServers":{"docs":{"type":"http","url":"https://developers.openai.com/mcp","enabled_tools":["search_openai_docs","fetch_openai_doc"]}}}
```

Supported transports: stdio (`command`, optional `args`, `env_vars`) and HTTP
(`url`, optional `bearer_token_env_var`). Tool allow/deny lists and enabled/required
booleans are preserved. Other fields fail closed instead of being silently dropped.
`env` values, headers, SSE, variable interpolation and platform-specific executable
macros require explicit manual conversion. Use environment variable names, never
commit tokens. Secrets in URL/args are the operator's responsibility. Importing
configuration doesn't run a server. Inspect local launcher commands before use.
OAuth login and live health are separate: use `codex mcp login <server>` where
supported, then exercise the actual tool. `doctor` validates files, not connectivity.
With --mcp-config the managed MCP section is replaced; without it update preserves
that section. Unmanaged server definitions remain untouched; duplicate ids are errors.

Parent sandbox/approval and managed policy remain authoritative. Reviewer prompts
aren't a tool ACL; MCP external writes are not constrained by filesystem read-only.
Use tool lists and server permissions to restrict them. No automatic permission
bypass, network enablement, trust changes or model override is installed.

## Wave/gate and context parity

Five artifacts, G1/G2/G3, SHA-bound approvals, MAX_REVIEW_ITERATIONS=3 and the
implementer's TDD limit remain in the shared protocol. `wave gate feature 1
--expect IMPLEMENTING` returns 0 only for that exact state; mismatches return 1,
invalid inputs return 2. It is a state assertion, not an approval authority or
an always-on tool interceptor. Call it again before transition; concurrent edits
between check and action are not transactionally prevented. Approval hashes detect
changed content but do not authenticate a person. Explicit human approval/autopilot
is still required by the skill. Review verdicts and evidence remain agent-generated;
the CLI doesn't prove tests ran or independently enforce the iteration counter.

The orchestrator delegates four native roles and requires fresh contexts. Where a
runtime cannot provide fresh contexts or enough agent slots, stop and report the
limitation; don't label an in-context simulation independent review. Snapshot tracked
and untracked contents before/after reviewers. Test caches can need write permissions.

Resume through `wave status --json`, CURRENT_STATE, ledger and the five artifacts.
Persist base_ref, round counter, blockers and commands before compaction. Native
Codex memory is optional, never the gate database. AGENTS.md is repository guidance,
not a replacement for Codex system/developer instructions. Keep it small; load skill
bodies, banks and handoffs on demand. No Claude/Antigravity memory or hook event is
assumed equivalent. Current Codex has lifecycle hooks with its own schema/trust flow;
this adapter uses explicit gate commands and installs no always-on hooks.

## Validation and limitations

Run `python3 -m unittest discover -s tests -v` for installer, preservation, malformed
config/MCP, status/approval lifecycle and all-platform regression checks. Run
`python3 tests/smoke/smoke.py --targets codex --yes` for live model-backed checks
(costs tokens, needs login/network). WARN/SKIP is inconclusive, not a passed E2E test.
Codex JSONL observations distinguish delegation evidence from parent prose; runtime
versions that omit collaboration events cannot prove delegation through smoke logs.

Sources:
- [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
- [Local skills](https://learn.chatgpt.com/docs/build-skills)
- [Subagents and inherited permissions](https://learn.chatgpt.com/docs/agent-configuration/subagents)
- [Config and MCP fields](https://learn.chatgpt.com/docs/config-file/config-reference)
- [Plugin hooks and trust scope](https://developers.openai.com/plugins/build/plugins)


## Optional guard prototype (November 8, 2026)

`wave guard` now provides a separate opt-in hook/contract layer and a restricted
macOS verification runner. The original adapter behavior above remains the default.
Read [codex-guards.md](codex-guards.md) before enabling: native subagent role identity
is not exposed by the shared session ID, so this prototype is NOT seamless one-chat
role enforcement. It neither changes global policy nor auto-trusts hooks.
