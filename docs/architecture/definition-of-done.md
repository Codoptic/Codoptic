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
| Long-session follow-up (a second message in the same thread) | `long-session-followup` (two turns, `followUps` in the runner) |
| Ask-user flow (question panel, Other answer, typed answer) | `ambiguous-ask` (code mode only; partial: the Other and typed-answer paths need a person and are not run headless) |
| Plan, then build (plan mode, then code mode on the plan) | `plan-then-build` (two turns, `followUps` in the runner) |
| Terminal-heavy work (long command, background process, cwd) | `terminal-long-build` (long command; partial: background process and cwd are not covered) |
| Search across a large repository (grep, glob, read) | `search-large-repo` |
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
- CI (`.github/workflows/ci.yml`) runs on pull requests and on demand (`gh workflow run CI`), not on every push to main, to keep the free-plan minutes. Before every push, the full local gate above runs. At the end of each milestone, one CI run is started with `gh workflow run CI` and watched once with `gh run watch`. The workflow's actions must declare a Node 24 runtime. `npm ci` must pass on a fresh clone (the lockfile is regenerated with npm 10, which Node 22 bundles).
- The lockfile is regenerated with npm 10 (`npx -y npm@10 install --package-lock-only --ignore-scripts`), never with the npm that ships with Node 24: that one drops the `@emnapi/core` and `@emnapi/runtime` 1.11.3 entries and `npm ci` then fails in CI (this happened twice: at 04ee343 and again after the MCP SDK was installed, found by the CI run on 6145fc6). After any dependency change, check `grep -c '"node_modules/@emnapi/runtime"' package-lock.json` prints 1.

### G7. Comparison with other tools

The goal is parity with Claude Code, OpenCode and Cursor. A side-by-side run uses the same tasks, fixtures and graders wherever a product can be driven headless here. Claude Code is measured (`claude -p`). OpenCode is not installed and Cursor has no headless agent, so both are unmeasured, and no gate claims parity with them. See [agent-bench.md](agent-bench.md#side-by-side-g7).

### G8. Long-horizon durability

A long mission must stay bounded, keep its goal, and keep its prompt prefix stable between compactions. The gate is set from measurements, not guesses (see [long-horizon-mission.md](long-horizon-mission.md)).

Deterministic part (`lib/code-space/runtime/__tests__/soak/longRun.test.ts`, scripted provider, no spend), measured on the commit that adds it:

| Metric | Measured (2,000 calls / 4,000 calls) | Gate |
|---|---|---|
| Compactions per run | 186 / 372 | at least 1 per 50 calls (40 / 80) |
| Goal retention (goal present in the request after every compaction) | 1.0 / 1.0 | exactly 1.0; any miss fails |
| Prefix stability (non-compaction request pairs whose earlier request is a prefix of the later) | 1.0 / 1.0 | at least 0.95 |
| Wipes outside compactions | 0 / 0 | at most 2 per compaction |
| Requests over the hard limit | 0 / 0 | 0 |
| Messages in any request | at most 240 | at most 240 |

Fault list status: F2 (repeat cycles) and F6 (overflow) covered by group C and D; F3 (provider stall) fixed and tested; F4 (429 storm) bounded at 9 attempts by decision; F5 (truncated tool arguments) **open**, the providers already treat broken arguments as truncated but no test covers it; F7 (kill -9 and resume) **not run**, its harness is not built; F8 (abort while a command runs) verified; F9 and F10 (restart) covered by group E. Group B and C remainders landed: checkpoints in the state folder with a cap, event paging, a bounded sequence cache, a wall-clock limit per scheduled package, a double-submit guard, one retry budget per model call, and batched heartbeats.

Real-model part (LH-1 to LH-4 in the benchmark spec): **not run.** Its thresholds are not set, so G8 is not green.

## Status as of `29b684f`

| Gate | Status | Evidence |
|---|---|---|
| G1 Reliability | **Green on `6f88086`, acceptance on the final commit pending.** Full run `g1-6f88086` (fr-code, 16 tasks x 5, concurrency 3): **80 of 80 pass (100%)**, median 124 s, mean 14.6 tool calls, 6 recoverable tool errors in 80 runs. The two failures of `g1-2a19a3f` (`py-traceback#1`, a workspace lock held by an earlier run, and `terminal-long-build#1`, `out/digest.txt` missing) did not recur; their causes are recorded in agent-bench.md. This run is 11 commits behind the head, so it does not count as the final-commit acceptance: a run on the last runtime commit is still to be taken and recorded here. | agent-bench.md; `g1-6f88086.json` in the bench worktree |
| G2 Coverage | **Not green.** Terminal-heavy and large-repository search have tasks. Long-session follow-up (`long-session-followup`) and plan-then-build (`plan-then-build`) have tasks, and the runner supports their follow-up turns. Both are unmeasured at the current commit. | agent-bench.md |
| G3 No regression | **Not measured against a fixed baseline.** Edit-failure counts per task are in the bench logs (`editErr`); only rename-everywhere and from-scratch-cli recorded any on `29b684f`. | agent-bench.md |
| G4 Budgets | **Not green.** Median wall time is 146 s across 13 tasks. `rename-everywhere` (560 s on `29b684f`) and `from-scratch-cli` (402 to 443 s) remain over their budgets. | agent-bench.md |
| G5 Audit | **Open.** About 20 findings remain open, including two decisions for the user (SR-1 redaction and TL-3 auto-run). | [audit-log.md](audit-log.md) |
| G6 Repository | Green at `b29481a`: tsc, vitest (1,439 tests), eslint and check:cycles. | Gate output |
| G7 Comparison | Claude Code measured: 13 of 13, $2.24, median 13 s. OpenCode and Cursor unmeasured (not installed; no headless agent). | agent-bench.md |
| G8 Long-horizon durability | **Not green.** The deterministic soak meets its gates. The real-model LH tasks and the F7 kill-and-resume are not run. | Soak output; [audit-log.md](audit-log.md) |

Nothing is declared done until every row above is green on `origin/main`.
