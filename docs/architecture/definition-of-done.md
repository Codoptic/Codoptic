# Definition of done for the code agent

This is the bar for calling the Code Space agent finished. Every gate is measurable, and the agent is not done until every gate is green on the latest `origin/main`, measured on the same commit that is released.

The gates are checked with `scripts/agent-bench` (see [agent-bench.md](agent-bench.md)) against the model alias `fr-code`, plus the repository gate. The bench grades each task with hidden checks; a task passes only when its grader passes.

## Gates

### G1. Reliability

- Every task in the bench passes in **5 of 5** repeats on `fr-code`, on the release commit. That is the final-delivery bar.
- Per-commit smoke: the full set once, and the three historically flaky tasks (`answer-question`, `rename-everywhere`, `feature-json-format`) three times each.
- A task that passes 4 of 5 is not green. It is a defect to fix, not a rate to report.

### G2. Coverage

The bench must cover each of these, with at least one task each. Tasks exist on disk; a category with no task is a gap.

| Category | Covered by today |
|---|---|
| Multi-file refactor | `rename-everywhere` |
| Debugging from a failing test | `py-traceback`, `js-unlocalised` |
| Long-session follow-up (a second message in the same thread) | **missing** |
| Ask-user flow (question panel, Other answer, typed answer) | `ambiguous-ask` (code mode only) |
| Plan, then build (plan mode, then code mode on the plan) | **missing** |
| Terminal-heavy work (long command, background process, cwd) | **missing** |
| Search across a large repository (grep, glob, read) | `large-file-edit` (partial) |
| Feature from a spec | `feature-json-format`, `from-scratch-cli` |
| Answer a question, no edits | `answer-question` |
| Git history | `git-archaeology` |
| CI repair | `red-ci` |

### G3. No regression

Against the baseline run recorded in [agent-bench.md](agent-bench.md) (the `main-8303eaa` second full pass, 20 runs):

- Tool errors per run must not exceed the baseline (1.35 per run).
- Edit-failure errors per run must not exceed the baseline's count, and no task may gain a failure mode it did not have.
- A run may not pass by editing a file the task says to leave alone (the grader must check this).

### G4. Budgets

Per task, on `fr-code`, measured across the repeats:

- Median wall time at most **300 s**; 90th percentile at most **900 s**.
- Mean tool calls at most **25**; no run above **60** (a run above 60 is treated as a loop).

These are targets for a strict bar. Some tasks are over them today (see the status below).

### G5. Audit

- Zero open findings. Every finding from the adversarial, QA, API, architecture and agentic-verifier reviews is either fixed with a test, or closed with a recorded reason agreed with the user.
- The audit log is [audit-log.md](audit-log.md). A finding without a status line is open.

### G6. Repository

- `npx tsc --noEmit`, `npx vitest run`, `npx eslint lib/code-space components/code-space app/api/code-space --quiet` and `npm run -s check:cycles` all pass on the release commit.
- The benched commit and the release commit are the same SHA.
- No commit carries an attribution trailer. Check with `git log -1 --format=%B`.
- The working tree has no uncommitted changes to agent code.

### G7. Comparison with other tools

The goal is parity with Claude Code, OpenCode and Cursor. A side-by-side run uses the same tasks, fixtures and graders wherever a product can be driven headless here. Claude Code is measured (`claude -p`). OpenCode is not installed and Cursor has no headless agent, so both are unmeasured, and no gate claims parity with them. See [agent-bench.md](agent-bench.md#side-by-side-g7).

## Status as of `29b684f`

| Gate | Status | Evidence |
|---|---|---|
| G1 Reliability | **Not green.** Codoptic passed 13 of 13 on `e3fd1d8` (one attempt per task) and 13 of 13 on `29b684f` (three tasks rerun after a token error at server start). The bar is 5 of 5 repeats per task, which has not been run. | [agent-bench.md](agent-bench.md) `main-e3fd1d8-frcode`, `main-29b684f-frcode` |
| G2 Coverage | **Not green.** Terminal-heavy and large-repository search now have tasks. Long-session follow-up and plan-then-build still have none, and the multi-turn runner for them is not built. | agent-bench.md |
| G3 No regression | **Not measured against a fixed baseline.** Edit-failure counts per task are in the bench logs (`editErr`); only rename-everywhere and from-scratch-cli recorded any on `29b684f`. | agent-bench.md |
| G4 Budgets | **Not green.** Median wall time is 146 s across 13 tasks. `rename-everywhere` (560 s on `29b684f`) and `from-scratch-cli` (402 to 443 s) remain over their budgets. | agent-bench.md |
| G5 Audit | **Open.** About 20 findings remain open, including two decisions for the user (SR-1 redaction and TL-3 auto-run). | [audit-log.md](audit-log.md) |
| G6 Repository | Green at `b29481a`: tsc, vitest (1,439 tests), eslint and check:cycles. | Gate output |
| G7 Comparison | Claude Code measured: 13 of 13, $2.24, median 13 s. OpenCode and Cursor unmeasured (not installed; no headless agent). | agent-bench.md |

Nothing is declared done until every row above is green on `origin/main`.
