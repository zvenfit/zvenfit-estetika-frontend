# One-chat Codex controller (opt-in, activation required)

This is a separate path from the hook-only prototype in `codex-guards.md`.
It preserves the intended conversation: one coordinator receives a feature,
breaks it into microwaves, drafts plan/specification, asks the human at G1/G2,
then invokes the controller to implement, verify, independently review, retry
within the approved budget, and return at G3. The human need not open or manually
bind four worker chats.

## Architecture and actual boundaries

- `policy/controller.py`: a stdio MCP server. It owns lifecycle state in an
  explicitly configured directory outside the target repository.
- `policy/workers.py`: launches a fresh `codex exec` process/session for each
  assigned role through the existing ChatGPT login. No OpenAI API SDK or copied
  authentication secret is required. The controller chooses the role; tool
  arguments cannot impersonate a reviewer or supply approval.
- Implementer/reviewers work on bounded disposable snapshots, with explicit
  runtime permission profiles. The launcher validates changes before applying
  scoped implementation output. Reviewer snapshots are read-only and receive
  the approved handoff/risk analysis plus the actual implementation diff,
  without other reviewers' current conclusions.
- The verification runner records actual exit status and source snapshots.
  The macOS backend denies project/state writes and direct network access,
  permitting temporary outputs only in scratch.
- Human decisions use MCP `elicitation/create`. An `approved=true` tool argument
  is not accepted. The server rechecks artifact hashes after the human answers.
- One live controller holds a project lock; state changes use compare-and-swap
  checks. These prevent cooperative concurrent controllers and stale transitions,
  not an unrestricted hostile host process or a user editing source mid-merge.

**The coordinator itself must run read-only, with no writable access to controller
state or controller source and no alternate write-capable tools.** Adding this
MCP server to an unrestricted coding chat does not create that boundary. The
harness source cannot be inside the target project; self-updating the harness
requires a separate trusted install. User/managed rules remain authoritative.

Independent sessions are a real context boundary, not shared in-chat personas.
They do not automatically provide complete confidentiality: source data shown to
workers can contain sensitive information, and filesystem profile coverage and
external tool restrictions must be verified for the installed Codex version.
No general claim of “unbypassable agents” is made.

## Invocation-local chat launcher

`policy/chat.py`, exposed by `wave chat`, launches a restricted coordinator with
only this controller enabled as MCP. It does not register a persistent server,
change global configuration, save credentials, or grant hook trust. Review the
invocation and trusted source before starting it:

```sh
./bin/wave chat --root /path/to/target-project --control /path/to/operator-state/project --print-command
./bin/wave chat --root /path/to/target-project --control /path/to/operator-state/project
```

The printed command is informational: its temporary scratch directory expires
when the inspection command exits. Use `wave chat` itself to allocate live scratch.
The harness source and external control directory must be outside the target.
Do not register the controller in an unrestricted full-write chat as an equivalent
security boundary. The MCP client must support human form elicitation; unsupported
clients fail approval instead of accepting model-authored confirmation.

## Coordinator recipe

1. Read the user's feature and repository architecture. Decompose the feature
   into bounded vertical slices with explicit acceptance criteria and testable
   risk evidence. Keep future-wave notes in the repository instead of accumulating
   implementation detail in the conversation.
2. Call `prepare_plan` with the first wave's contract and plan. A contract uses
   the schema in `examples/guards/contract.json`; specify concrete write scope,
   exact test argv, timeout and maximum iterations.
3. Call `request_approval(stage="plan")`. Stop if the human declines.
4. Call `prepare_spec` with `what_if` and `handoff`, then
   `request_approval(stage="spec")`. Stop if declined.
5. Call `run_wave` once. The controller chooses implementer and three distinct
   reviewer roles; performs checks before review; uses fresh worker sessions;
   reruns final checks after generating review/close artifacts; and stops on
   budget exhaustion, malformed output, stale approvals or integrity failures.
6. When state is `closing`, summarize actual results and call
   `request_approval(stage="close")`. This is G3, not a hidden auto-approval.
7. After closure, propose the next microwave and repeat. Closed-wave artifacts
   and a completed-wave history are retained. Existing unrelated wave directories
   are never silently overwritten.

If a reviewer process is interrupted, a subsequent `run_wave` can restart a fresh
implementation/review round within the original budget and approvals. Exhausted
budgets do not reset automatically. The controller does not auto-commit, push,
deploy, delete source files, install dependencies or broaden permissions.

## Traceability and context

Wave files remain under `docs/roadmap-records/<feature>/waves/W<n>-<slug>/`:
plan, what-if, handoff, individual reports, aggregate review and close report.
`controller-events.jsonl` is a repository copy of operational events, not an
approval database. Authoritative state, worker JSONL logs, exit codes and usage
records stay in external control storage. At specification approval the controller
captures a content-addressed external baseline, binding its source hash to the
approved contract. Review diffs compare the entire current wave to this baseline,
including earlier correction rounds, rather than trusting worker-supplied diffs.
`implementation.diff` is a repository trace copy; the baseline and per-iteration
diff records remain external and unavailable in worker snapshots. Prior wave
baselines are retained. Current-wave generated documents are excluded from the
implementation comparison; their approval hashes are checked separately. The `status` tool returns the current
phase, iteration count, completed-wave history and operational stats.

To keep the coordinator context small, read summaries and required handoff paths,
not entire worker transcripts. This implementation uses fresh worker sessions,
not persistent subagent memories. Token counts come from actual Codex events;
productivity claims such as “2 hours to 40 minutes” require a separate measured
baseline, not an inference from these logs.

## Verification status and remaining activation checks

`tests/test_controller.py` verifies protocol/state behavior with worker substitutes:
self-approval rejection, missing elicitation support, stale targets while a form
is open, fixed role dispatch, iteration limits, failed-check handling, source
changes during review, same-project controller locking, declined/retried close,
and completed-wave preservation. These tests do **not** establish live Codex E2E.

Before production use, verify with the installed CLI and a disposable project:
- the exact coordinator profile and tool inventory;
- real human elicitation at G1/G2/G3;
- worker process identities and actual read/write/network boundaries;
- adversarial write/role/approval attempts, malformed outputs and interruptions;
- source unchanged on failed/denied runs and expected scoped edits on success.

Keep a distinction between “source and tests implemented”, “live worker probe
passed”, and “full one-chat integration activated and verified”.


## Launch and verified evidence

The launcher first asks for explicit permission to enable the controller for this
process. Only that reviewed MCP surface is auto-callable; its human gates remain
real elicitation requests. Other MCP/apps/plugins/native delegation are disabled
for the coordinator and workers. It verifies the effective runtime write roots,
not just the desired config, and refuses unexpected broader access. Worker shell
environments do not inherit user credentials. Source config cannot silently
broaden the checked filesystem profile.

The live fixture pipeline and adversarial probes are documented in
[verification evidence](verification/codex-controller-2026-11-08.md). Real interactive
owner acceptance remains a final activation check; noninteractive absence of a
human was verified to leave the plan unapproved.
