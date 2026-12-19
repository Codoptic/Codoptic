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

### G7. Comparison with other tools (not yet measurable here)

The goal is parity with Claude Code, OpenCode and Cursor. This bench does not run those tools, so it cannot prove parity, and no gate here claims it. A head-to-head run on the same tasks needs the user's decision and access. It is listed as an open decision, not as done.

## Status as of `4ca71b8`

| Gate | Status | Evidence |
|---|---|---|
| G1 Reliability | **Not green.** Core set passes 2 of 2 on every task (20 of 20 across two full passes). The final bar is 5 of 5. | [agent-bench.md](agent-bench.md) `main-8303eaa` rows |
| G2 Coverage | **Not green.** Four categories have no task (long-session follow-up, plan then build, terminal-heavy, and a large-repository search). | Table above |
| G3 No regression | **Not measured against a fixed baseline yet.** The `main-8303eaa` second pass is the baseline; the edit-failure count still needs extracting from the logs. | agent-bench.md |
| G4 Budgets | **Not green.** Median wall time for `rename-everywhere` (~460 s) and `from-scratch-cli` (~550–950 s) is over budget. Mean tool calls are within 25 on the core set. | agent-bench.md |
| G5 Audit | **Open.** Audit passes were started on this DoD; see [audit-log.md](audit-log.md). | audit-log.md |
| G6 Repository | Green on the last gate run (tests 1,395, lint, cycles). Re-run on the release commit. | Gate output |
| G7 Comparison | Out of scope for this bench; open decision. | — |

Nothing is declared done until every row above is green on `origin/main`.
