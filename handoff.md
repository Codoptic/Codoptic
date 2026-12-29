# Handoff: Codoptic session record

_Written: 29 December 2026, about 22:45 (UTC+11). Covers 28 to 29 December. Next actions are in [takeover.md](takeover.md)._

**Start here:** CI on `main` passes, and the build of code commit `6c3e80bc` is live on port 3230. The long goal from 28 December (below) is **not complete**. Read `takeover.md` and continue from its first item.

## 1. Goal and scope

### The long goal (28 December, still open)
The user's words, condensed. Contract: `.goal-loop/harness-horizon-contract.md` in the main checkout.
- **Coding and agentic quality:** close gaps against Claude Code, Codex and OpenCode in research, harness, tools, worktrees, git, shell, context, testing, evaluation, CI/CD and knowledge graph. Sub-agents and side chat should work like a chat agent: streaming, readable, and durable until their goal is met.
- **Long-horizon tasks:** keep working for hours, days or weeks, even without `/goal`. A mission writes its contract first, runs the project's checks, and does not wrap up early.
- **Orbyn Engineer** (github.com/orbyn-dev/orbyn-engineering): research it, then confirm with the user, over several question rounds, what to adopt, skip or leave.
- **Tic:** research Grok bot, Duet, Dots, Hermes, OpenClaw and others, and adopt what fits.
- **UI:** keep refining phone and desktop. Prefer icons, or very short labels with tooltips.
- **Named skills:** ai-dev-skills, api-audit, architecture-audit, ai-chat-experience, test-driven-development, agentic-researcher, reverse-engineer-anything, continuous-refine-loop, qa-tester, ask-before-deciding, frontend-skill or design-taste-frontend.

### The CI goal (29 December, done)
"Make the CI workflow pass on origin/main." The user chose: fix both the lint errors and the stale smoke test, plus whatever else CI needs.

## 2. Session behaviour and standing rules
- Commit and push finished work to `origin/main` without asking. Never force-push, amend pushed commits, or update git config.
- No `Co-authored-by` or any agent attribution. Tools add it: check `git log -1 --format=%B`. This session commits with `git commit-tree` plus `git update-ref` to avoid the injected trailer.
- Stage files by name. Never `git add -A`, `git commit -a` or bare `git stash`.
- **Never enable fast mode**, for the session or any subagent.
- Subagent model: the user asked for `grok-4.7-high` swarms on the long goal, and picked Sonnet for the CI work.
- Ask before critical product decisions, with the question tool.
- Build, test and ship in a continuous-refine-loop with strict QA. Write the test first for behaviour changes. Never weaken or delete a test to pass.
- Verify UI changes in a browser. Report anything not run as unverified.
- State points directly and affirmatively.
- Ask before each FreeRouter production deploy and before downloading anything not yet approved. No paid-model tests.
- The repository is public: keep addresses, bot names, private hosts and key values out of committed files.

## 3. Questions asked and decisions approved

| When | Question | Answer |
| --- | --- | --- |
| 28 Dec | Who commits the other agent's files | "Still working": leave them to that agent |
| 28 Dec | Long mission while other work goes on | Leave it running |
| 29 Dec, early | Tools blocked by a `preToolUse` hook | User: hook list emptied, check again |
| 29 Dec, early | Still blocked | Write a detailed handoff and start a new session |
| 29 Dec, early | Where the handoff goes, and commit it | Replace `handoff.md`, yes commit (blocked then; done by this file) |
| 29 Dec | Restart the device and re-check the hook | Resolved: tools work, `~/.cursor/hooks.json` has `preToolUse: []` |
| 29 Dec | Old lint errors and stale smoke test | "Fix both until CI passes" |
| 29 Dec | This handoff | Clear immediate defects, then write `handoff.md` and `takeover.md` |

Decisions taken by the agent during the CI work (not put to the user):
- CI stays on Node 22, because the README promises Node 22.13 or newer. The code and test config were fixed to suit it.
- The job is pinned to `ubuntu-24.04`, because Playwright 1.60 cannot install Chromium on 26.04 (today's `ubuntu-latest`).

## 4. Work completed

`git log --reverse --oneline 98f0fb43..origin/main` lists every commit. In groups:
- **Merge of the other agent's work** and follow-ups: `6058be20` to `d820f107` (hooks, helpers, mission checks, phone follow, narrow-window Analytics, icon controls, alerts to several addresses).
- **Icon-first controls:** `060d440b` to `ec9a3c40`, `bdcd8339`, `96227d81` to `c49ffe33`, `74df22e9`.
- **Analytics, alert mail, README:** `672f9f4c`, `016c059f` (from a side chat).
- **Files and Markdown in Code, Tic, email, Telegram:** `bed2387e`, `4a0ecb49`.
- **Slow-work notices and research reading:** from `f8d38a97` (runs, helpers, side answers, reviews, comparisons, research), with `490a9869` and `ed8b9c95` for diagrams.
- **Markdown rendering across the UI:** `8adb01bf` to `4e092a17`.
- **CI:** `273ac383` (4 real import cycles), `2d8e0436` (76 lint errors, no `eslint-disable`), `100c918e` (smoke test), then `8ea1ed16`, `88df82ef`, `2e8466f9`, `6c3e80bc`.

Real product bugs fixed by the CI work, all Linux or Node 22 only:
- `lib/code-space/runtime/lsp/manager.ts`: `dash` rejected the process-group kill command.
- `lib/code-space/runtime/tools/terminalTools.ts`: bash 5 repeated pipe records, so exit codes went to the wrong pipe.
- `lib/code-space/runtime/checkCommands.ts`: `node --test` TAP output hid failing and zero-test runs.
- `vitest.config.mts`: `node:sqlite` is now external to Vite.

### State at handoff
- **CI:** the run on `2e8466f9` passed every step (typecheck, lint with 0 errors and 276 warnings, cycle check, unit and integration tests, build, browser smoke test). The run on `6c3e80bc` (one more test-only fix, run 52509944454) also passed.
- **Live app:** port 3230, build `EYIHK2Q3AlDykfcmIr9Ck` from `6c3e80bc`, started detached from the main checkout with `node scripts/local-server.mjs start -H 127.0.0.1 -p 3230`. Log: `~/Downloads/codoptic-agent-bench/tools/live-3230.log`. `/`, `/code`, `/diagram`, `/runs`, `/settings`, `/analytics`, `/tic`, `/phone` returned 200; `/research` redirects to the Runs page.
- **Long mission** (`goal-long3`, port 3208): server down, state `waiting` after two 429 errors from the independent check. Not graded.
- **Worktrees:** `~/Downloads/codoptic-verify` (branch `fix-ci`, this work), `~/Downloads/codoptic-split-layer` (branch `split-layer-icon`, used to build live), `~/Downloads/codoptic-agent-bench/wt-qa`.
- **Main checkout** `~/Downloads/projects/Codoptic`: branch `main`, far behind `origin/main`, with uncommitted files that are not from this session (listed in `takeover.md`).

## 5. Failed attempts and traps
- `ubuntu-latest` moved to 26.04 and broke the Chromium install.
- Linux `ps` reports processor time in whole seconds. A short sampling window in a test reads a busy process as idle.
- A test that overflows an output buffer only slightly passes or fails with pipe chunk size. Overflow by more than head plus tail.
- `unset PIPESTATUS` inside a trap does not stop bash 5 restoring it.
- A server started with `nohup ... &` inside an agent shell died when the command returned. Start it in its own session.
- In zsh, `$FILES` is not split into words. Use an array.
- A busy Mac fails timing tests (`goalMode`, `screenCheckSite`, `soak/longRun`). Rerun alone before calling a failure real.
- Never `next build` in the main checkout while the app serves from its `.next`.
- `next dev` and `next build` rewrite `AGENTS.md` and `next-env.d.ts`.
- After adding dependencies, regenerate the lockfile with `npm@10`.
- CI runs only on pull requests and manual dispatch, so a push to `main` is not checked by itself.
- Unverified: whether the research-title Markdown looks right on the live app (no saved reports there; unit tests cover it).

## 6. Where to look
- Earlier history (Tic, Analytics, phone, benchmarks, gotchas): the previous version of this file, `git show 6c3e80bc:handoff.md`.
- Gap research: `research_notes/` and `reports/` in the main checkout (uncommitted), especially `research_notes/Harness horizon round/`.
- Journals: `.goal-loop/` in the main checkout and in `codoptic-verify` (ignored by git).
- Benchmarks and build scripts: `~/Downloads/codoptic-agent-bench/`.
- Skills worth loading: `continuous-refine-loop`, `qa-tester`, `concurrent-agent-safety`, `git-commit-hygiene`.
