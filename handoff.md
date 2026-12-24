# Handoff: Codoptic rebuild (agent, diagrams, redesign)

_Written: 24 December 2026. Replaces the 23 December handoff (in git history). Focus: general continuation._

**Start here:** `main` is tested and pushed at `4f717f4`. No branch or worktree is left to merge. The main open item is rebuild speed on one large module.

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

## 5. Next Steps
1. Rebuild speed: trace `scripts/agent-bench/results/re-cmp6-end-fretboard-guards-B.trace.jsonl`. Model turns are 79 to 99% of wall time, so cut turn count (repeated reads of the spec, waiting by polling) and stop it writing its own test files before the source is done.
2. Run `fretboard-guards` at least three times before claiming a change helped.
3. Record iteration 7 in `.goal-loop/re-journal.jsonl`.

Definition of done: the large module rebuilds inside the time limit at a score level with Claude across repeated runs.

## 6. Relevant Files & Skills
- `lib/code-space/runtime/codeAgentLoop.ts`, `lib/code-space/runtime/tools/editTools.ts`, `scripts/agent-bench/re-bench.ts`, `scripts/agent-bench/external.ts`.
- Skills: `liam-skills:continuous-refine-loop`, `liam-skills:qa-tester`.
