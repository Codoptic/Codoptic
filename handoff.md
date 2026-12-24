# Handoff: Codoptic rebuild (agent, diagrams, redesign)

_Written: 24 December 2026. Replaces the 23 December handoff (in git history). Focus: general continuation._

**Start here:** `main` is tested and pushed at `1181e6e`. DeepSeek V4.1 Flash is no longer offered by FreeRouter (503), and Nemotron Super VL scored only 13 and 15 of 122 on the large module, so that benchmark needs a stronger model. Earlier state: No branch or worktree is left to merge. The main open item is rebuild speed on one large module.

## 1. Goal & Scope
- Bring Codoptic to Claude-level quality on long autonomous software work, measured by the re-bench, and refine the whole platform.
- User's choices: see the 23 December handoff; since then DeepSeek V4.1 Flash first on FreeRouter (code goes to TokenHarbor, accepted), four-way bench on writer, fretboard and dls, and the zod, openai, vitest, happy-dom and mermaid upgrades.
- Working rules: push finished work to `origin/main` without asking; no attribution trailers; ask before each FreeRouter production deploy and before downloading anything not yet approved.

## 2. Current State
- Suite: 2055 + 1924 passed, 1 skipped, slow 2 passed; `tsc` clean; `next build` exit 0.
- Re-bench `fretboard-guards` (rebuild from pooled spec): 101/122 (`cmp6-end`, was 18 and 40). Claude Code haiku 115/122. Still cut off at 45 minutes. One run; this module varies widely.
- Other modules: writer-score 15/15 (11 min), dls-optimize 19/19 (22 min). Claude: 3.5 to 14 min.
- Live: code review found 3 of 3 planted bugs in 159 s; a two-model comparison produced all three fixes from both models.
- `.codoptic-cache/server-store.json` was trimmed to 1,000 records of each kind; the untrimmed file is `server-store.backup.json` beside it.
- Uncommitted on purpose: `AGENTS.md`, `docs/architecture/agent-bench.md`, `next-env.d.ts`, `reports/`, `research_notes/`, `scripts/agent-bench/results/`, `scripts/agent-probes/results/`.

## 3. Key Decisions
- `CODE_SPACE_MAX_AUTONOMY` stays unset: the ceiling is the operator's to set.
- Monaco is served from `public/monaco`, copied by `scripts/copy-monaco.mjs` (postinstall, prebuild, server start).
- No npm `overrides` for Monaco's DOMPurify: Monaco bundles its own copy, so an override only hides the warning.

## 4. Gotchas
- `npm audit` shows Monaco's bundled DOMPurify 3.4.17 (high) until Monaco releases a newer copy.
- A comparison try waits on the board when its model runs an unlisted command such as `node -e`. Approvals are the user's.
- A git add with one bad path stages nothing.
- Unverified: a page reload once lost the open project and session in Code Space.
- FreeRouter has two keys; the DeepSeek free allowance can be spent mid-run (429), and the ladder then moves on.

## 4b. Iteration 7 (24 December, evening)
- Fixed: helpers' read-only shell could not run vitest or tsc (most commands in `cmp6-end`); scratch writes are limited to Vite config copies, caches, tsbuildinfo and `.eslintcache`; commands have their own budget; writer reports are framed, longer and keep their ending; an empty file is not "written"; a quote in the project path no longer breaks the sandbox.
- Open, from haiku testers: every writer receives the whole spec (about 141k characters); the repair pass gives up after two text-only attempts (seen in `nem-c` with 27 minutes left); turn count (about 190 against Claude's 56) is the main cost.
- Bench setup: prime the server's token (one request) before the first run, or it fails with 401.

## 4c. Iteration 8 (24 December, night)
- Fixed: a resumed run gets its own two send-backs (the repair pass no longer gives up after one reply); read_file is sized to the model (48k to 160k characters, shared by a turn's reads); writer requests open with the same system prompt, tools and documents (user chose this over sending sections).
- None of iterations 7 and 8 is benchmarked: needs DeepSeek back on FreeRouter, then fretboard-guards three times.
- Unverified: whether any provider behind FreeRouter actually caches the shared opening.

## 4d. Iteration 9 (24 December, night)
- Fixed (`c9f6c55`): reload lost panel settings (dev) and left the file tree empty; wide side panels squeezed the editor; a restarted goal deleted its conversation; a second compaction lost edit and check state; a provider outage during the goal check ended the run; two "keep" requests applied two models; discard deleted an interrupted try's only copy; `alt [x]` became a node; `graph`-named nodes read as Mermaid; a folder passed as a node source.
- Known, not changed: helper worktrees link to the project's `node_modules` (a helper's install changes yours); git-ignored files a helper writes are not kept; the MCP SDK answers nothing to `params: null`; a goal restarted after a crash has no request-supplied API key.

### 4e. Live multi-hour goal run (24-25 Dec 2026)

Rebuild of the writer backend from a 138k-character spec, full access, FreeRouter free models (DeepSeek returned 404, so Nemotron Super VL throughout). Project copy `~/Downloads/codoptic-agent-bench/goal-long`, run logs `goal-long-state/`.

- Result: goal marked met after 2 checks, about 2 h 06 min, 44M input tokens, $0. Hidden tests **104/198** (best earlier Codoptic 101, Claude Code 180). Its own 112 tests pass but cover 4 of 18 modules.
- Survived two server restarts and resumed by itself.
- Fixed: empty model name (`949e9f6`); empty file refused as unread (`035a6c4`); evidence bundle counted as read, so a resumed run overwrote finished modules with blind shorter ones, e.g. `rubric.js` 36 KB to 2 KB (`d48b8cf`); helpers not told the project folder (one ran `find /`, raising a macOS prompt) and review reading minified bundles (`56dcf76`). The damaged files were not restored, so the score includes that damage.
- Fixed: **the goal judge accepted partial evidence.** It now takes the condition apart into a checklist (from the condition and the project's files, before seeing any evidence) and judges each item. Replayed on this run's thread: "not met" 3 of 3, naming the 14 untested modules; an easier true condition "met" 3 of 3. A per-part field on the single call was tried first and changed nothing. One extra model call per check.
- Open: the agent changed `client/src/lib/exam.js` to fit its own backend, against "the rest of the project works as before", and nothing flagged it.
- Open: unbenchmarked since: the last two fixes landed after most of the run.

## 5. Next Steps
1. Rebuild speed: trace `scripts/agent-bench/results/re-cmp6-end-fretboard-guards-B.trace.jsonl`. Model turns are 79 to 99% of wall time, so cut turn count (repeated reads of the spec, waiting by polling) and stop it writing its own test files before the source is done.
2. Run `fretboard-guards` at least three times before claiming a change helped.
3. Record iteration 7 in `.goal-loop/re-journal.jsonl`.

Definition of done: the large module rebuilds inside the time limit at a score level with Claude across repeated runs.

## 6. Relevant Files & Skills
- `lib/code-space/runtime/codeAgentLoop.ts`, `lib/code-space/runtime/tools/editTools.ts`, `scripts/agent-bench/re-bench.ts`, `scripts/agent-bench/external.ts`.
- Skills: `liam-skills:continuous-refine-loop`, `liam-skills:qa-tester`.
