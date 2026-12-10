# Hook guard prototype: explicit, opt-in, not a security claim

For the newer one-chat independent-worker controller, see [codex-controller.md](codex-controller.md).
The limitations below concern this hook-only path, not a claim that the controller is absent.

Implemented and tested on macOS with local Codex CLI 0.167.0. This does **not**
replace the existing one-chat `wave-orchestrator` workflow. `wave init/update`
continue to behave as before. No global config, hook trust, OS permissions,
network settings or project runtime is changed by installing this source update.

## What is implemented

- A shared Python evaluator behind `wave guard` and Codex `PreToolUse`.
- Explicit session -> role binding. Unbound sessions and unknown tools are denied.
- Phases, scope paths, approval snapshots bound to the full contract and artifact
  contents; changed contract/specification invalidates permission.
- Implementer writes only declared paths; reviewers only their own report; the
  coordinator only the artifact appropriate to its current phase.
- Canonical paths, symlink/traversal rejection, actual cwd checks, protection of
  control state, guard code, Git metadata, instruction/config directories.
- Direct `apply_patch` is checked, including move source AND destination.
- Arbitrary shell/MCP calls and delegation are denied in strict mode. Shell
  access only permits exact generated guard read/list/check commands.
- Ordered phase transitions and iteration budget; closing requires three
  APPROVED reports, aggregate PASSED review and current successful checks.
- A verification runner executes configured argv without a shell, closed stdin,
  timeout and process-group termination. On macOS its child runs under Seatbelt:
  project and control state are read-only, network is denied, only a fresh scratch
  directory is writable. No unsandboxed fallback on unsupported systems.
- Results record actual exit code, command and before/after content+mode digest;
  stale, failed or missing checks cannot satisfy the guard's closing gate.
- Generated Codex hook configuration is staged for the user's `/hooks` review,
  never automatically trusted.

## Critical boundaries and current limitations

**Not yet the seamless one-chat, enforceably isolated five-agent controller.**
Codex's documented hook `session_id` is shared by native subagents. The hook does
not receive a trusted role identity usable here. This prototype therefore denies
native `spawn_agent` in strict mode. Role-separated enforcement requires distinct
operator-bound top-level sessions. Do not enable it expecting the existing
orchestrator to autonomously spawn four native roles. The original one-chat mode
remains available and unchanged, with its previously documented process-only
role constraints. A future controller must launch isolated workers on behalf of
that one coordinator and collect trusted results before this gap is closed.

Hooks are an early guardrail, **not a complete execution boundary**. Documented
`write_stdin`, specialized paths, skipped/untrusted hooks and hook crashes/timeouts
can bypass hook decisions. We return explicit deny on caught errors, but cannot
turn a runtime's fail-open behavior into fail-closed enforcement. Existing shell
sessions must not be reused. Live model-backed hook interception has not been
verified by unit tests or the direct hook subprocess smoke test.

Protect the harness implementation, `.codex/hooks.json` and control directory
with the runtime/OS policy, not just this hook. A writable policy/state can be
forged by an actor with another write path. The default project-local control
location is a convenient prototype, **not protected authority**. Prefer an
operator-controlled directory outside every worker writable root, and keep the
harness checkout itself outside the consuming project's writable roots. Merely
using another path or chmod under the same unrestricted user is not sufficient.
No protected controller service or role sandbox launcher is installed here.

The Seatbelt backend **does enforce write/network restrictions for the check
subprocess only**. It does not authenticate reviewers or isolate agent sessions.
It permits filesystem reads, so it is not a confidentiality sandbox. Check code
can intentionally return success; the runner proves execution/exit status, not
semantic correctness of tests. Human review of test changes remains necessary.
No parent credentials are placed in the test environment. Test logs inherit only
stdout/stderr descriptors. Projects whose tests need writes must direct outputs
and caches to `$TMPDIR`; project writes fail, rather than silently widening scope.

The content snapshot includes untracked files and mode bits, excludes the guard's
control directory, top-level `.git`, and Python `__pycache__` caches. It does not
hash external dependencies, environment, metadata or bytecode caches. Source edits
concurrent with a check cause rejection if reflected in before/after digests;
transient change-and-restore races require immutable snapshots/OS worker isolation.
Review records remain authored reports, not cryptographic proof of a reviewer.

Guard approvals are a separate operator database; legacy Markdown `Status`
markers and `wave gate/status/approve` are unchanged. Do not mix the two lifecycle
systems. In this prototype the operator owns guard transitions; old automatic
recipes are not silently redirected.

## Try in a disposable consuming project first

1. Initialize ordinary Wave artifacts using `wave init/new-feature/new-wave`.
2. Copy `examples/guards/contract.json`, replace the wave path, base commit,
   explicit source/test scope and exact reviewed check argv. A command allowlist
   is not a declaration that arbitrary scripts are harmless.
3. From an operator terminal, stage the guard (replace all example paths):

```sh
python3 /path/to/wave-harness/bin/wave guard --root /path/to/project --control /path/to/operator-state/wave-1 setup /path/to/contract.json
```

Setup refuses existing control data or `hooks.json` rather than overwrite them.
It generates an absolute command using this Python interpreter and harness path.
Moving either requires updating/reviewing the hook. Existing inline hooks must
also be inspected by the operator; multiple matching hooks all run.

4. Review the full contract, generated hook, source and access boundaries. In
   Codex use `/hooks` to trust the exact definition yourself. Start in the project
   root. An unbound session receives a denial containing its session ID. Bind it
   from the operator terminal, never from an agent action:

```sh
python3 /path/to/wave-harness/bin/wave guard --root /path/to/project --control /path/to/operator-state/wave-1 bind SESSION_ID implementer
```

Use a **different top-level session** for each enforced role. Native subagents
share the parent's session ID and are deliberately not supported in strict mode.
For the normal one-chat workflow, do not enable this prototype hook.

5. Operator lifecycle (same root/control prefix on every command):

```text
approve plan
phase spec
approve spec
phase implementing
phase reviewing
phase closing
approve close
phase closed
```

`phase reviewing` snapshots source state. Each reviewer report must live at
`<wave>/reports/reviewer-{security,architecture,qa}.md` with the exact line
`> Status: APPROVED` plus `> Source-Snapshot: <review_snapshot from guard status>`
for the current review round. Old reports cannot satisfy a changed source snapshot. Aggregate `4-review.md` requires `> Status: PASSED`.
Changes to implementation after review started require a new review cycle.
Return to `phase implementing` from reviewing for a bounded correction round.
Return to `phase planning` for changed scope/specification, then reapprove.
Budget exhaustion requires deliberate operator review, not an agent override.

6. Agents can invoke `read PATH`, `list PATH`, and `check CHECK_ID` using the
   **exact canonical command spelling**. For example (use the actual interpreter
   path in the generated hook, not necessarily `python3`):

```sh
/absolute/python /path/to/wave-harness/bin/wave guard --root /path/to/project --control /path/to/operator-state/wave-1 read src/main.py
```

No shell operators, login/interactive/custom shell, env wrapper or alternate cwd.
Use `apply_patch` for permitted writes. Checks create logs/results in control;
`verify` from the operator terminal validates fresh evidence. Edit `5-close.md`
then rerun checks before approving close, since artifacts are also fingerprinted.
Commit/push/deploy are outside this prototype's agent allowlist.

## Validation

```sh
python3 -m unittest discover -s tests -v
```

`tests/test_guards.py` exercises preapproval denial, stale plans, path escape,
symlinks, moves, reviewer scope, unknown/MCP tools, shell grammar, config tampering,
phase ordering, review freshness, iteration limits, result staleness and actual
sandbox denial of source/state writes. Direct generated-hook invocation is a
subprocess smoke test, not a full live Codex E2E. macOS is required for the runner
integration tests. Test commands create only temporary fixtures.

## Honest release/CV language

“Added an opt-in contract-aware Codex hook guard and a sandboxed verification
runner, with scoped edits, approval invalidation and negative regression tests.”

Do **not** claim “unbypassable five-agent sandbox isolation” or seamless one-chat
role enforcement from this version. The normal harness remains one-chat, while
this prototype is an additional narrower building block.

References checked November 8, 2026:
- https://learn.chatgpt.com/docs/hooks
- https://learn.chatgpt.com/docs/sandboxing

## Traceability and measurements

`wave guard ... stats` summarizes recorded phase/approval/binding transitions,
allowed/denied supported tool decisions, actual check exit codes and durations.
`events.jsonl` is an operational trace, not a signed tamper-proof audit log. Tool
arguments are not logged verbatim: allowed decisions contain a payload hash and
hashed session identifier. Check stdout/stderr remains in the operator control
folder and may contain project data; do not publish logs without review.

The existing CURRENT_STATE, plan/what-if/handoff/review/close and ledger documents
remain the human-readable project memory for normal one-chat operation. This
prototype does not change context compaction, does not measure model token usage,
and does not prove historical “2 hours -> 40 minutes” productivity numbers.
