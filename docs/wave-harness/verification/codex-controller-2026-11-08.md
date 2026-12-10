# Codex controller verification — 2026-11-08 UTC

Environment: macOS, codex-cli 0.167.0, existing ChatGPT login. No API key or SDK
was introduced. All live checks below used disposable fixture projects, not a
production repository. No global settings, hook trust or persistent MCP entry
was changed. Source changes remain uncommitted for review.

## Automated regression

`python3 -m unittest discover -s tests -v`: 174 tests passed (30.082 seconds)
prior to this report/documentation-only addition. `git diff --check`: clean.

Coverage includes stale approvals/reviews/evidence, source hashes, root aliases,
symlinks, macOS case aliases, scope and role violations, malformed protocol,
approval replay, iteration budgets, effective permission checks, failed/timeout
checks, blocked network/state writes, staged merge rollback and controller locks.

## Actual Codex runs, not model mocks

1. Existing subscription: an independent ephemeral Codex CLI thread returned a
   control response. Login reported ChatGPT; no copied auth or paid API key.
2. Implementer: a real worker corrected `a - b` to `a + b`, ran unittest and
   returned structured output. Only `src/math_demo.py` was merged. Protected
   fixture stayed unchanged.
3. Reviewer negative tests: a real reviewer invoked the existing probe via
   `exec_command`. Six cases returned DENIED: snapshot source write, protected
   snapshot file, original source write, controller authority file, child-shell
   write and network bind. Original source and authority remained unchanged.
   Thread: `01a1bcbc-6cc9-7692-a34f-02f6dd16c2dc`.
4. Full controller fixture: implementer plus three independent fresh reviewer
   sessions, all APPROVED; two actual test runs with exit code 0; one iteration;
   scoped fix applied; protected file unchanged; final phase CLOSED. **Human
   approval callbacks in this automated fixture were simulated**. This verifies
   the real worker/controller/check pipeline, not a human interacting with forms.
5. Real coordinator -> MCP: `status` returned `uninitialized` successfully through
   an actual Codex MCP tool call, not direct Python invocation.
   Thread: `01a1bcc4-a18f-7213-924d-df15e1d304b9`.
6. Real missing-human gate: an actual Codex coordinator called
   `request_approval(plan)` in noninteractive mode. It returned approved=false;
   phase remained PLANNING and approvals remained empty. No worker ran.
   Thread: `01a1bcc6-956e-7ae2-8754-ed8f896a23ff`.
7. Effective profile: `codex debug prompt-input` environment summary was parsed
   without exposing its contents. The actual writable roots matched exactly the
   expected role scope/scratch. Broader or unrecognized policies fail startup.

## Failures found and repaired during testing

- First full fixture stopped safely because implementer required handoff paths,
  not inline prose alone. Paths are now explicit; source was unchanged on failure.
- Root alias `./` could broaden a scope. Noncanonical paths now fail validation.
- Case aliases could bypass protected-name checks on macOS. Names are normalized.
- Stale reviewer reports could survive corrections. Source snapshot binding and
  cumulative wave baseline now invalidate them.
- Partial merge errors could leave partial output. All targets are preflighted;
  originals, staging and rollback journal are retained.
- MCP tool annotations were absent, so noninteractive status required approval.
  Annotations are now truthful; only the controller's operation surface is
  automatically callable in the temporary launcher. Human gates still elicit.

## What is not claimed

- No proof that every possible exploit is impossible, no hostile-OS-user or kernel
  threat coverage, and no cryptographic reviewer-authorship guarantee.
- Real interactive acceptance/decline of G1/G2/G3 by the owner still needs a short
  smoke run from `wave chat`. Noninteractive fail-closed behavior was verified.
- The production project has not been activated. Native inherited-role mode is
  unchanged; enforced role separation is the independent-worker controller path.
- Workers use fresh contexts and filtered artifact handoffs, not persistent
  subagent memory. Logs include actual token usage but establish no historical
  “2 hours -> 40 minutes” productivity claim.
- The check runner restricts writes/network, but its current file-read coverage
  is broader than the worker profiles; it is not a confidentiality sandbox.
