# Handoff: Codoptic session record

_Updated: 2 January 2027, evening (UTC+11). Covers 28 December to 2 January. Next actions are in [takeover.md](takeover.md)._

**Start here:** round six is live on port 3230 (the build of `928992ef`). CI on `main` passes for `0f358e25`, one commit earlier. The long goal from 28 December (below) is **not complete**. Read `takeover.md` and continue from its first item.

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
| 29 Dec, late | Long mission; 429 on the independent check | Grade as is; retry with backoff, no person needed |
| 29 Dec, late | Orbyn ideas, Tic extras, Code Space features | Build all that were offered, with a well-structured flow and no added friction |
| 29 Dec, late | When CI runs | By hand, once for each large batch, to save the free quota |
| 29 Dec, late | Old branches, worktree, container, stray files | Deleted; main checkout updated |
| 30 Dec | Slack | No Slack account: compare with OpenClaw and Hermes instead of trying it |
| 30 Dec | WhatsApp | Link the user's own number; the ban risk was accepted |
| 30 Dec | Local speech | `mlx-whisper` installed under `~/.codoptic`, using a model already on the Mac |
| 30 Dec | Commands reading key folders, network on | Leave as is |
| 30 Dec | Automatic goals | After 20 model turns, not 8 |
| 30 Dec | Helper cap, token budget | Neither |

| 31 Dec | Harness round: what to build | All groups offered; scope in `takeover.md` |
| 31 Dec | Small, tested edits | Skip the second check |
| 31 Dec | A goal whose evidence is doubtful | Send back once, then "needs your look" |
| 31 Dec | Tests that failed before the goal | Count only when the goal asks for passing tests |
| 31 Dec | Temporary folders; web search and second-model advice | Do not ask; leave exactly as it is |
| 1 Jan | Round six: what to build | All groups offered, Tic starting at login, a private link for designs, Microsoft 365 built and connected later |

Decisions taken by the agent during the CI work (not put to the user):
- CI stays on Node 22, because the README promises Node 22.13 or newer. The code and test config were fixed to suit it.
- The job is pinned to `ubuntu-24.04`, because Playwright 1.60 cannot install Chromium on 26.04 (today's `ubuntu-latest`).

## 4. Work completed

`git log --reverse --oneline 088b3f23..origin/main` lists every commit of the takeover round (29 and 30 December 2026). The round before it is in `git show 088b3f23:handoff.md`.

**Decided by the user and built**
- **Runs:** a stalled reply is dropped and another route tried; repeated output is stopped; the independent check retries a 429 by itself (one minute up to an hour), still shown as waiting.
- **Code Space:** effort levels (Off, Low, Medium, High), `/code-review --fix`, a saved security audit, a conflict screen, a merge queue that re-checks each copy on the latest code, split view, undo for saved memories.
- **Tic:** Keep/Forget on facts, memory undo, handoff between Tics, Slack (Socket Mode), skills by demonstration (browser extension 1.5.2).
- **Everywhere:** a Needs you inbox, Markdown and Mermaid in every channel (diagrams go out as pictures), talk-over for Tic's voice, plain approval labels, Good and Bad on finished replies.

**Found while driving the app, and fixed**
- A helper could not be continued in the next message: each message is a new run, and helpers were kept per run. They are now kept per conversation (`helperRetain.ts`), clamped to the new message's access, and deleted with the conversation.
- The independent check invented a call form (`smallest([3,1,2])`) and the agent changed approved code for it. It now reads how the project already calls the code (`knownCalls.ts`).
- Mermaid labels with brackets were not drawn (`lib/markdown/mermaidLabels.ts`).
- The phone showed the closing answer twice; the Keep box showed in both split panes; Tic's newest words slid out of view when a diagram drew late.

**Behaviour changes to know**
- Pausing the merge queue stops a copy before its merge. Package scripts with risky text ask first. Fixes started from the Runs board without a level only propose changes.

**Later on 30 December**
- **Tic:** WhatsApp through Baileys (own number only), local Whisper, and talk mode that speaks and can be interrupted.
- **Completion checks:** a point the independent check left open needs a line that a run really printed. Only points the request asks for send the agent back (`askedPoints` in `goalJudge.ts`). A no-tests check does not block when there were none before, if git confirms it.
- **Loop journal:** a round is decided at Revalidate, and a passed round says to finish.
- **Goals and helpers:** goal time survives restarts and waits; helper folders with ignored output are kept; queued writers can be stopped.
- **Tools:** no-match searches are not failures; finished but invalid arguments are called invalid, not cut off; a note after eight failed calls in a row.

**Round 5 (30 and 31 December)**
- **Code Space:** helpers that resume after a restart, best of several tries, saved workflows, run control from Terminal, issue to pull request, proof on pull requests, watch after merge.
- **Tic:** interrupt and several jobs at once, documents and sheets, tidy files with undo, watches and meetings, own small scripts, pictures, user-described agents, plugins.
- **New products:** Codesign (chat and a full editor, with export) and Costudio (script, storyboard, voice, music, and free video clips made on the Mac).
- **Interface:** answer from phone notifications, notes on changed lines, point at the preview, ask from anywhere, a Plugins page.
- What the last trials showed is in `takeover.md`.

**Found by using the release build, after every test had passed**
- The model picked in Settings was not sent by Codesign and Costudio, and "Local Model" was forgotten on reload. Use `chosenModel()` for every request that runs a model.
- Codesign's chat sent two keys its route refused. Hold what a page sends against the route's own schema in a test.
- A new design's blank board had the name the plan wanted, so nothing was drawn. `planSpots` now puts the first board on it.
- Costudio crashed on a change written flat, and the model then said "Done". A turn whose every change was refused now says so.

### Measured
- Comparison with other agents, one run each on 15 tasks: OpenCode (free model) 14, Claude Code on Haiku 14, Codex on gpt-6-luna 13, Codoptic 13 (12 before the fixes), Codex (free model) 12. Median time for Codoptic fell from 319 s to 143 s; OpenCode took 85 s. Times are rough: the Mac was busy.
- `fretboard-guards`: 60, 30 and 20 of 122, then 74 after a fix for stuck helpers. Later results are in `takeover.md`.
- A long run met its goal after about 3 hours on free models, across a 10-minute outage and a restart. Its work was not checked independently.
- `goal-long3` graded on a copy: 123 of 199 (best before 102, Claude Code 180). The user chose not to resume it.
- Helper follow-up after a server restart, free model: answered from memory, no second read of the file.

### Not verified
- Slack against the real service; the demonstration recorder in a real browser; talking over Tic by voice since its fix; approvals, photos and voice notes over WhatsApp.
- The benefit of the new independent-check prompt: 4 of 4 right answers passed and 2 of 2 wrong ones were caught, but rate limits spoiled the comparison with the old version.

## 5. Failed attempts and traps
- Asked for a list of which points a request asks for, the free model kept invented ones. Asked about one point at a time, it was steady. Replay a new model check on recorded cases before relying on it.
- Tests of a page and tests of its route can both pass while the two do not fit. Drive the real page with a real model before a release.
- A test inside 50 ms of the one before it can share Tic's "same message" window. Wait it out, or use another Tic id.
- Shell edits are not in the run's ledger, so an empty ledger does not mean nothing changed.
- Tests for `mission/` live in `mission/__tests__/`, not in `runtime/__tests__/`. Run both.
- A test server's token file changes at start: send one request, then read it.
- A write nobody waits for must work out its folder once, at the start. In tests the folder changes under it, and the clean-up then fails the whole file (GitHub CI, 30 December).
- `ubuntu-latest` moved to 26.04 and broke the Chromium install.
- Linux `ps` reports processor time in whole seconds. A short sampling window in a test reads a busy process as idle.
- A test that overflows an output buffer only slightly passes or fails with pipe chunk size. Overflow by more than head plus tail.
- `unset PIPESTATUS` inside a trap does not stop bash 5 restoring it.
- A server started with `nohup ... &` inside an agent shell died when the command returned. Start it in its own session.
- In zsh, `$FILES` is not split into words. Use an array.
- Test filler that repeats one sentence looks like a stuck reply and is cut off. Number the lines.
- Tests that share one conversation id now share its helpers. Clear them with `removeRetainedHelpersOf` first.
- A busy Mac fails timing tests (`goalMode`, `budgetLoop`, `longHorizonWakes`, `screenCheckSite`, `soak/longRun`, `tic/turns`). Rerun alone before calling a failure real.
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
