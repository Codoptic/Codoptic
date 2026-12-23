# Handoff: Codoptic rebuild (agent, diagrams, redesign)

_Written: 23 December 2026. The user paused the job to save AI credit. Do nothing until they say CONTINUE. Focus then: general continuation._

**Start here:** `main` is tested and pushed. Two unmerged local branches hold finished diagram work and the new API routes (section 2). First action: merge them, run the full suite, look at the result in a browser, then build the Runs page.

## 1. Goal & Scope
- Bring Codoptic to Claude-level quality on long autonomous software work, measured by the re-bench (reverse-engineer, then rebuild a local project), and refine the whole platform.
- The user chose (all confirmed by question):
  - Agent: goal mode (done), run header and log (done), parallel worktrees plus the same task on several models, run board and PR review.
  - Diagrams: click node to source, drift check, import/save/versions, real shapes and an MCP server.
  - UI: full redesign in the "Run line" direction, light and dark with a switch.
  - Up to 20 writers at once. The shell asks before reading secrets only.
- Working rules: push finished work to `origin/main` without asking; no attribution trailers; ask before each FreeRouter production deploy; use haiku sub-agents.

## 2. Current State & Changes Made
**On `main`, pushed**
- `dd33f9b`: helpers sent in one turn start together (`codeAgentLoop.ts`, `prefetchReads`); worktrees link installed dependencies (`worktreeManager.ts`); run records (`runIndex.ts`); model comparison engine (`compareRuns.ts`); review engine (`codeReview.ts`, `tools/reviewTools.ts`). All under `lib/code-space/runtime/`.
- Full suite on it: every test passed except the tool parity list, which was then fixed and re-run on its own.
- Not yet run with a live model: comparison and code review. Nothing in the UI reaches either one yet.

**Local branch `worktree-agent-a8d36b72b978f50c2` (`6d5d3f5`), not pushed.** Contains `main` plus:
- Source links and drift check: `lib/diagram-drift/`, `components/diagram/DriftPanel.tsx`, `/code?root=&file=&line=`.
- Open, save, Mermaid import, JSON export, copy PNG, versions: `lib/import/`, `lib/state/`, `components/diagram/`. I fixed four ways this could overwrite work.
- API routes: `app/api/code-space/{board,comparisons,reviews}`, `lib/code-space/runtime/modelTarget.ts`. No route tests yet.
- Checked: type check, and 130 tests in the diagram and state folders. Full suite and browser check not run.

**Local branch `worktree-agent-a4a179075e1a444b5` (`8274861`), not pushed.** Node shapes, UML class boxes and relations, sequence diagrams. Its own 242 tests pass by the helper's report. I have not reviewed it and nobody has looked at it rendered.

**Environment**
- Everything I started is stopped: bench, bench server (3203), dev server (3230), helpers. No goal is waiting to resume that I know of.
- Uncommitted in the main checkout, left alone on purpose: `AGENTS.md`, `docs/architecture/agent-bench.md`, `next-env.d.ts`, `reports/`, `research_notes/`, `scripts/agent-bench/results/`, `scripts/agent-probes/results/`.
- Bench worktree `wt-bench` is in the session scratch folder, which a restart wipes. Run `git worktree prune` if it is gone.

## 3. Key Decisions & Rationale
- Comparisons use the person's own autonomy setting, never full access: full access skips the risky-command check. Commands that need approval wait on the board.
- Reviews resolve keys through `resolveProviderCredentials`, which refuses to send a server key to an address the page chose.
- A review with no reviewer answers is a failure, not a clean result. Findings must quote code that exists.
- Runs page: a new mode in the shared shell at `/runs`, using the Run line colours. Design: `reports/redesign-directions/index.html` and https://claude.ai/artifact/LL6xEmk7C5wuXT8pJnrrUq

## 4. Failed Attempts & Gotchas
- **`31e84fb` did not achieve its aim.** In sysC11 (stopped at about 16 minutes, not scored) the model was asked for the whole file list and answered with one file, so files were again written one by one. Asking again will not fix it: take the list from a structured plan step. Trace: `scripts/agent-bench/results/re-sysC11-writer-system-B.trace.jsonl`, 357–439 s.
- The same trace shows a `create_files` call whose `files` arrived as invalid JSON text, costing a turn.
- Whole-system rebuild scores out of 199: Claude 180; Codoptic best 101 (sysC5), sysC8 33 with thinking off for writers. sysC8's score has not been told to the user. sys18 is recorded as both 75 and 102: re-grade before quoting it.
- Merging the shapes branch conflicts in `lib/dsl/compiler.ts`; keep both sides (`source` and `shape`/`relation`).
- Vitest: `--maxWorkers` needs `--minWorkers=1` here. Run the soak test (`runtime/__tests__/soak/longRun.test.ts`, 200 s under load) in its own process beside capped shards.
- In zsh, `$B:lib/x` is read as a modifier; write `${B}:lib/x`.
- Unverified: a page reload once lost the open project and session in Code Space.
- FreeRouter: two keys only, Nemotron Ultra limited to 50 requests a day per key, so 20 writers will not be 20 times faster.

## 5. Next Steps
1. Review the shapes branch, merge both branches into `main`, run the full suite, then check in a browser: every shape, a sequence diagram, source links, versions, copy PNG, light and dark. Push.
2. Add route tests; build the Runs page (needs you, working, finished; answer approvals; start and read reviews and comparisons). Try one live review and one live comparison.
3. Fix the single-file listing problem above, then run the re-bench and score it against 101 and 180.
4. Build the MCP server for diagrams (not started).
5. Redesign the whole app: PRODUCT.md first, tokens and theme switch, labelled navigation, then DESIGN.md.
6. Work through the open defects:
   - Safety and reliability: `ConfirmDialog` confirms on any Enter; `keyPool.ts` rotates keys on a gateway-wide 429; model-written patterns run unguarded in `ptySessionManager.ts` and `backgroundJobs.ts`; `server-store.json` is rewritten whole on each write; 11 `npm audit` findings, one critical.
   - UI: mic and attach buttons do nothing; the composer Stop button is tiny; `examples/flow.txt` fails its own check.
7. Record iteration 6 in `.goal-loop/re-journal.jsonl` (nothing recorded for it yet).

Definition of done: all chosen features reachable in the UI and checked in a browser, full suite green, and a scored re-bench reported against Claude.

## 6. Relevant Files & Skills
- Inspect first: `lib/code-space/runtime/codeAgentLoop.ts`, `lib/code-space/runtime/tools/editTools.ts` (file listing), `components/code-space/RunHeader.tsx`, `app/globals.css`, `components/shell/ModeToggle.tsx`.
- Bench: `scripts/agent-bench/re-bench.ts`; fixtures in `~/Downloads/codoptic-agent-bench/re/`.
- Skills: `impeccable` and `liam-skills:frontend-skill` for the redesign; `liam-skills:continuous-refine-loop` and `liam-skills:qa-tester` for the loop; `liam-skills:mcp-server-builder` for step 4.
