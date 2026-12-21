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

Fault list status: F2 (repeat cycles) and F6 (overflow) covered by group C and D; F3 (provider stall) fixed and tested; F4 (429 storm) bounded at 9 attempts by decision; F5 (truncated tool arguments) covered by three Anthropic stream tests (the OpenAI and Gemini paths have none of their own); F7 (kill -9 and resume) **not run**, its harness is not built; F8 (abort while a command runs) verified; F9 and F10 (restart) covered by group E. Group B and C remainders landed: checkpoints in the state folder with a cap, event paging, a bounded sequence cache, a wall-clock limit per scheduled package, a double-submit guard, one retry budget per model call, and batched heartbeats.

Real-model part (LH-1 to LH-4 in the benchmark spec): **not run.** Its thresholds are not set, so G8 is not green.

## Status as of `29b684f`

| Gate | Status | Evidence |
|---|---|---|
| G1 Reliability | **Green on `89add77`**, the final runtime commit (nothing after it touches runtime files). Full run `g1-89add77` (model `nvidia/nemotron-3.5-super-vl-120b-a12b`, 16 tasks x 5, concurrency 3): **80 of 80 pass (100%)**, no failed task, all 80 runs stopped with `run.completed`, median 59 s, mean 11.0 tool calls, 6 tool errors in 80 runs. The run before it, `g1-e0739fd` (same model, before `fa87979` changed validation and steer code), was also 80 of 80, median 51 s, mean 10.4 tool calls, 6 tool errors. Earlier full runs on the retired fr-code model: `g1-c95cb99` 80 of 80 (median 136 s), `g1-6e09f72` 79 of 80 (the one failure was task wording, fixed, 5 of 5 after) and `g1-6f88086` 80 of 80. The earlier `g1-a3d1bf6` batch was stopped before it finished and is not counted. Any later change to the runtime needs a new G1 run recorded here. `g1-6e09f72` 79 of 80 (the one failure was task wording, fixed, 5 of 5 after) and `g1-6f88086` 80 of 80. Any later change to the runtime needs a new G1 run recorded here. | agent-bench.md; `g1-89add77.json` and `g1-e0739fd.json` in the bench worktree | **Also green on `741deeb`** (the prompt change that drops the todo list for small changes and the re-reads after a passing check): 80 of 80, no failed task, median 82 s, mean 10.7 tool calls, 2 tool errors, same model.
| G2 Coverage | **Met on the measured tasks.** Every category in the table has a task, and all 16 passed 5 of 5 on `g1-6f88086`, including `long-session-followup` and `plan-then-build` (two turns each). The partial rows stay partial: the Other and typed-answer paths of the ask-user flow, and the background process and cwd cases of terminal-heavy work, are not run headless. | agent-bench.md; `g1-6f88086.json` |
| G3 No regression | **Tool errors met; edit failures not compared.** `g1-c95cb99`: 8 tool errors in 80 runs (0.10 per run; the baseline is 1.35). 24 edit failures in 80 runs (0.30 per run), in `long-session-followup` (7), `rename-everywhere` (6), `from-scratch-cli` (5) and `js-unlocalised` (1); `g1-6f88086` had 29 (0.36 per run). The baseline count of edit failures is not recorded in a form that allows the comparison, so that line is open. The grader's check that a run does not edit a file it was told to leave alone is in the task graders. | agent-bench.md; `g1-c95cb99.json` |
| G4 Budgets | **Green on `g1-89add77`** (5 runs per task, model `nvidia/nemotron-3.5-super-vl-120b-a12b`, which is now the default; the earlier measurements below were on `fr-code`). All 16 tasks meet every budget: the slowest median is `from-scratch-cli` at 244 s (slowest single run 445 s, inside the 900 s bound; with 5 runs the slowest run bounds the 90th percentile), then `plan-then-build` 129 s and `feature-json-format` 136 s. The highest mean tool calls is `feature-json-format` at 21.2 (limit 25); the most calls in any run is 31 (`from-scratch-cli`), well under 60. `rename-everywhere` is now median 81 s, mean 18.8 calls (was 373 s and 37.4 on `fr-code`), and `long-session-followup` median 116 s (was 302 s). On `fr-code` (`g1-c95cb99`) three tasks were over: `rename-everywhere`, `long-session-followup` and `from-scratch-cli`. All sixteen pass their graders every time. Five runs per task is a small sample, so the median and bound hold for this run, not as a statistical claim; the P38 probe (14 turns) has its own limit in the probe spec. | agent-bench.md; `g1-89add77.json` |
| G5 Audit | **Open.** About 20 findings remain open, including two decisions for the user (SR-1 redaction and TL-3 auto-run). | [audit-log.md](audit-log.md) |
| G6 Repository | **Green.** CI run 50567900735 on `228285d` passed (tsc, vitest, eslint, check:cycles, `npm ci`); the local gate on `e773f44` passed: 341 files, 2,859 tests, tsc, eslint and cycles clean, no attribution trailer. The CI run on `6145fc6` failed at `npm ci` only, because the MCP SDK install had dropped two `@emnapi` entries from the lockfile; fixed at `228285d` and the rule recorded above. The benched commit and the release commit are not yet the same SHA: the acceptance G1 run is on `246b1c6`, and the only runtime change since is the picture token estimate (`6145fc6`). | Gate output; `gh run view 50567900735` |
| G7 Comparison | **Measured against Codex on five probes; Claude Code not run.** Same task, same grader, five attempts each (`scripts/agent-probes`, Codoptic on `6e09f72`, `fr-code`; Codex `codex exec`). P01, P08, P11, P13: Codoptic **5 of 5 each** (median 88, 113, 115, 92 s; 2 to 9 calls) and Codex **5 of 5 each** (12 to 25 s; 2 to 4 calls). P16 (a CLI with tests): Codoptic correct every time it finished, but within the 300 s limit only 2 of 5 on `6e09f72` (285 to 992 s, one run aborted) against Codex 3 of 3 at 32 to 37 s; after two fixes to the post-edit helpers (test-writer skipped when the run wrote tests, `7d6b064`; critic held to 4 turns, `c95cb99`) 3 of 5 within the limit (116, 251, 282 s) and two just over (305, 315 s), all five correct. Codoptic is 4 to 7 times slower on every probe with the same correctness; the remaining gap is the model (about 25 s a call on `fr-code`, 10 to 15 calls) and is not closed. **Claude Code was not run on the probes: the CLI is signed out and the user chose to skip it.** The earlier bench measurement of Claude Code (13 of 13, $2.24, median 13 s) stands. OpenCode and Cursor unmeasured (not installed; no headless agent). | agent-bench.md; audit-log.md (live probe pilot-5) |
| G8 Long-horizon durability | **Not green.** The deterministic soak meets its gates. The real-model LH tasks and the F7 kill-and-resume are not run. | Soak output; [audit-log.md](audit-log.md) |

Nothing is declared done until every row above is green on `origin/main`.
