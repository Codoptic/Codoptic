# Code agent benchmark: baseline and gap matrix

`scripts/agent-bench` runs sixteen fixed tasks against a running Codoptic server and grades each with hidden checks (tests the agent never sees, or a behaviour check). Results are written to `scripts/agent-bench/results/<label>.json`. The sixteen tasks are: py-traceback, js-unlocalised, feature-json-format, large-file-edit, rename-everywhere, answer-question, git-archaeology, red-ci, ambiguous-ask, from-scratch-cli, terminal-long-build, search-large-repo, extract-module, long-session-followup, plan-then-build and no-test-command. The last one has no test script and must say what it did not verify. The rows below were run on sets of thirteen, fifteen or sixteen tasks, as each task was added (the two multi-turn tasks came next, then no-test-command), so compare only runs that covered the same set.

The G1 run on the current build is recorded in the table below once it completes. Runs before 307029e predate the GM-2 verdict change, so their pass counts are not comparable for tasks that finish without a check.

```bash
FREE_ROUTER_MODEL=fr-code npx tsx scripts/agent-bench/run.ts --base-url http://127.0.0.1:3201 --concurrency 3 --label <name>
```

Set `BENCH_TRACE=1` to print every tool call and error. Compare runs only when the model is the same: `fr-code` is a FreeRouter routing alias to heavy models, and a run without it uses `FREE_ROUTER_MODEL` from `.env.local`.

## Operating the bench server

- Start the server on a port you chose (3201 here) from the bench worktree, and wait for an authenticated call before starting a run: the server writes its token lazily, so a run started too early gets 401.
- Stop it only by its own PID, found with `lsof -ti :<port>` after checking that its working directory is the bench worktree. Never stop servers by a name pattern such as `pkill -f next-server`: that also stopped another project's server on port 3000 (incident on 4c889a5 work).

## Results

| Run | Model | Passed | Median time | Mean tool calls | Tool errors |
|---|---|---|---|---|---|
| baseline-089a843 (before the overhaul) | fr-code | 7/10 | 636 s | 37 | 39 |
| main-79de9b5 | `.env.local` model (Nemotron 3 Ultra) | 9/10 | 109 s | 16 | 16 |
| main-b7a59ba-frcode | fr-code | 8/10 | 176 s | 12.9 | 7 |
| main-4b233f5-frcode | fr-code | 7/10 | 168 s | 12.7 | 11 |
| main-c49eb54-frcode | fr-code | 8/10 | 180 s | 13.9 | 18 |
| main-0782f0d-frcode | fr-code | 10/10 | 179 s | 17.9 | 18 |
| main-0782f0d-frcode repeats (answer-question, rename-everywhere, feature-json-format ×3) | fr-code | 6/9 | 460 s | 28.4 | 27 |
| main-b55467b-frcode | fr-code | 9/10 | 214 s | 16.1 | 14 |
| main-b55467b-frcode repeats (×3) | fr-code | 7/9 (feature-json-format 3/3, rename-everywhere 3/3, answer-question 1/3) | 402 s | 29.8 | 20 |
| main-8303eaa-frcode | fr-code | 10/10 | 219 s | 14.5 | 8 |
| main-8303eaa-frcode repeats (answer-question, rename-everywhere, feature-json-format ×3) | fr-code | 9/9 | 466 s | 24.4 | 17 |
| main-8303eaa-frcode, second full pass (2 attempts per task) | fr-code | 20/20 | 189 s | 14.4 | 27 |
| main-e3fd1d8-frcode, full 13-task set (the three new tasks included) | fr-code | 13/13 | 146 s | 12.1 | 13 |
| main-29b684f-frcode, full 13-task set; py-traceback, js-unlocalised and feature-json-format rerun as `main-29b684f-retry` after a 401 at server start | fr-code | 13/13 | 146 s | 9.5 (10 tasks) and 15.0 (3 retried) | 11 |

The second row used a different model from the baseline, so it shows the direction, not a like-for-like gain. The third row repeats the baseline's model: 3.6 times faster at the median, a third of the tool calls and a fifth of the tool errors.

### Per task

| Task | Baseline (fr-code) | main-79de9b5 (Nemotron) | main-b7a59ba (fr-code) |
|---|---|---|---|
| js-unlocalised | pass, 636 s, 30 tools | pass, 87 s, 8 tools | pass, 113 s, 9 |
| py-traceback | pass, 664 s, 45 | pass, 109 s, 15 | pass, 221 s, 14 |
| feature-json-format | pass, 892 s, 46 | pass, 314 s, 37 (5 failed edits) | **fail** at 0 s: run store read mid-write ("Unexpected end of JSON input"); fixed |
| large-file-edit | pass, 454 s, 34 | pass, 98 s, 7 | pass, 103 s, 5 |
| answer-question | **fail**: answer replaced by "read-only question ... Blocker: context graph confidence is low" | pass, 137 s, 2 | pass, 168 s, 6 |
| rename-everywhere | **fail**: old name left in `.agent/runs/.../PLAN.md` | **fail**: old name left in `.codoptic-cache/knowledge-graph/graph.json` | pass, 282 s, 38 |
| red-ci | pass, 429 s, 30 | pass, 62 s, 9 | pass, 75 s, 7 |
| git-archaeology | pass, 552 s, 36 | pass, 88 s, 11 | pass, 176 s, 10 |
| ambiguous-ask | **fail**: edited 6 files instead of asking | pass, 51 s: asked with the question tool | **fail**: edited 3 files instead of asking |
| from-scratch-cli | pass, 678 s, 39 | pass, 387 s, 25 (3 failed edits) | pass, 650 s, 26 |

## Gap matrix

Each gap observed in the baseline, its cause, and the change that addresses it.

| Gap (evidence) | Cause | Fix |
|---|---|---|
| Wall time 7–15 min per task; first tool call at 434 s on the rename task | About 12 s per provider call; runtime set-up steps, stacked prompts and helper subagents added many model turns | One system contract, lean core tools with `load_tools`, helpers only for large or review-requested changes (ADR-9) |
| A question became a failed implementation (answer-question) | Implementation gates and recall escalation ran on a run with no edits | A run that answers without edits finishes as an answer (ADR-9) |
| Agent edited when it should ask (ambiguous-ask) | No pause on a clarifying question in Code mode | `ask_clarifying_questions` pauses the run; the answer continues the same thread (ADR-9) |
| Rename left the old name in agent files (rename-everywhere) | Run plans, logs, todos and the knowledge graph were written inside the repository | Agent state and the graph cache live in `~/.codoptic/projects/<project>` (ADR-11) |
| Read-only helpers could not run `git log` or `ls` (7 errors) | Read-only subagents run in Confirm mode, which blocked every shell command | Read-only commands are allowed in Confirm mode by a strict allow-list (`isReadOnlyShellLine`) |
| `Unknown artifactId` (4 errors) | Models quoted ids in their file-name form, or ids from an earlier run | Lookup accepts the file-name form and searches saved runs |
| `Cannot read /home/user/<project>/...`, `Directory not found: root` (5 errors) | Models guessed where the project lives | Guessed paths map onto the project by folder name; a missing folder answer shows the project's top level |
| Shell operators refused (`>`, `&&`) | `run_command` ran one program without a shell | Real shell with per-segment policy (earlier commit ef1e85d) |
| Rename left the old name in the knowledge graph cache | The graph was cached in `<repo>/.codoptic-cache/` | Graph cache moved to the project state folder (ADR-11) |
| A run failed at 0 s with "Unexpected end of JSON input" | The run store was rewritten in place while another run read it | Atomic writes (temp file, then rename) for the run and pending-validation stores |
| Helper called `write`; `create_files` arrived flat or as a JSON string | Habits from other agents' tool sets; argument repair only knew the tools shown that turn | Foreign tool names and shapes map onto ours; repair uses the full catalogue |
| fr-code edited "Add caching." instead of asking | The contract's ambiguity rule was abstract | The contract names the pattern (a short ask that says neither where nor what) |
| A question's answer was rejected and reported as blocked (answer-question, main-4b233f5) | Every Code run can edit, so a completion with no edits was always refused; the model then ended with text, which the run treated as unfinished, and an internal heuristic was appended as "Blocker" | A no-edit completion is questioned once, then accepted; a text ending is the answer; retrieval heuristics stay out of the reply |
| Repeats failed at 0 s; a slow task was cut at 900 s | Repeats of one task shared a fixture folder; the bench timeout was shorter than the slowest baseline pass | One folder per attempt; 30-minute timeout |
| A finished, tested change reported "needs review" (feature-json-format, every run) | The terminal trims output, so the first `git status` line lost its leading space and a fixed `slice(3)` read `EADME.md`; the completion hook repeated that finding as "unresolved edit failures"; a test-writer helper that ran out of turns counted as a failure | Status letters parsed by pattern; each gate reported once; a helper that runs out of turns is advisory |
| Final reply padded with runtime lines | File list, checkpoint note and helper test-script folder were appended to the model's summary | The reply is the model's summary, validation and at most one blocker |
| A run ended with "terminated" (rename-everywhere) | Node's fetch ends a response body that is silent for 300 s; a long model call sends nothing | Agent and run streams send a keep-alive comment every 15 s |
| A question answered from the default, not the caller's value (answer-question) | The model read the helper but not the caller that passes `attempts: 5` | The contract says to trace values to callers and config and to work arithmetic step by step |
| Audit findings in tools and memory | Edit: missing replace deleted text, a missing path was dropped, Python docstrings and tsconfig comments were rejected, file mode was lost. Search: secrets file contents via ripgrep, .gitignore ignored by glob, no path scope, silent caps. Compaction: a short oversized thread was never reduced and gained a copy of the rules each turn | All fixed with regression tests (commits 26e1771 onwards) |
| Edit refused 3 times, then 3 identical search misses (feature-json-format, main-0782f0d) | The model named the file once at the top level, not in each edit; a `join('\n')` search arrived with a real newline where the file has backslash-n | A top-level path applies to edits that name none, and a flat edit is one edit; a newline inside a string literal is re-escaped when that makes the search match |
| User data overwritten with test data (feature-json-format repeat, main-0782f0d) | `echo ... > data/sales.csv` to "create test data" replaced a tracked file the model never read | `run_command` refuses `>` or `tee` onto a tracked file the run has not read, as Claude Code's Write tool does |
| Question answered from a default (answer-question repeats, 1/3) | The model read `retry.mjs` only and did not look for the caller that passes `attempts: 5` | `read_file` lists a file's importers (from the knowledge graph) the first time it is read |
| Question still answered from a default after the importer note (answer-question, main-b55467b, 2/4) | The first message showed the 5-line caller as a skeleton (`get(url) { ... }`), so the model believed it had seen the file; `attempts: 5` was in the omitted body | A file that fits its budget is shown whole, and each file is labelled whole or skeleton |
| Chat full of runtime statuses | Progress titles were shown as assistant text | Compact tool lines; statuses in a collapsed Run details panel (ADR-10) |

## Side-by-side (G7)

The same 13 tasks, fixtures and hidden graders, run through each product that can be driven headless on this machine. `scripts/agent-bench/compare-claude-code.ts` runs `claude -p` in each task's fixture folder with `--permission-mode acceptEdits`, and writes `scripts/agent-bench/results/claude-code.json`.

| Product | Status | Passed | Reported cost | Notes |
|---|---|---|---|---|
| Claude Code 2.1.304 (`claude -p`, default Claude login) | Measured, one attempt per task | 13/13 | $2.24 total | Median 13 s per task (range 8 to 40 s); tool calls 2 to 9. The CLI prints SessionStart hook output from the user's global plugins into the stream; the parser ignores it. |
| Codoptic (`main-e3fd1d8-frcode`) | Measured, one attempt per task | 13/13 | model spend on FreeRouter | Same tasks and graders. Median 146 s against Claude Code's 13 s, so Codoptic is slower on this set. |
| OpenCode | Unmeasured | — | — | Not installed on this machine. Installing it needs the user's approval. |
| Cursor | Unmeasured | — | — | The `cursor` launcher is present, but there is no headless agent (`cursor-agent`) to drive the tasks. |

The Claude Code run is one attempt per task, so it shows the direction only. The G1 bar (5 of 5 repeats per task) applies to Codoptic, not to this baseline.

## Open

- A traced run of feature-json-format showed the remaining edit errors come from the test-writer helper (a foreign `write` tool, flat `create_files` arguments, and one syntax pre-validation rejection). The first two are fixed; the third is feedback the helper acted on.
- Final answers ran past the 240-character limit in `AGENTS.md`: the model's closing text was followed by the runtime's summary, which repeated it. The runtime now adds only sentences the model did not say; the model's own closing text can still be long.
- One repetition per task: pass rates on ten tasks move by 10 points with a single flaky run. Use `--repeat 3` before drawing conclusions from a one-task difference.
