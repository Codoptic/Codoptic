# Takeover: next steps for the coding agent

_31 December 2026. Background, rules and decisions are in [handoff.md](handoff.md). Read its section 2 (standing rules) before you touch anything._

## First ten minutes

```bash
git fetch && git status -sb && git log --oneline -5 origin/main
gh run list --repo Codoptic/Codoptic --workflow CI --limit 3
lsof -nP -iTCP:3230 -sTCP:LISTEN
```

CI is started by hand, once for each large batch, to save the free GitHub quota (the user's decision):
`gh workflow run CI --repo Codoptic/Codoptic --ref main`

## Round 5 (30 and 31 December): where it stands

The live app on port 3230 is still the build of `36b15255`. Everything below is newer and **not live**, and GitHub CI has not run on it.

**On `main`:** helpers that survive a restart, best of several tries, saved workflows, run control from the terminal, issue to pull request with proof and watching after the merge, pictures, Word, Excel, PowerPoint and PDF files, tidying folders with undo, more watches and meeting notes, agents made in the person's own words, comments on changed lines, answers from notifications, and rendering fixes for each chat app.

**On branches, with worktrees in `~/Downloads/codoptic-tk`:**
| Branch | Holds | Before merging |
| --- | --- | --- |
| `f5-ticjobs` | Tic goals that run for hours, corrected memories, the running-goal line | The 15-source research goal passes |
| `g1-codesign-join` | Codesign: agent, editor, layouts, exports | `l1-slides` and `l1-pages`: no layout spills its words |
| `i1-docs-join` | The document and slide designs | Merge the newest `g1-codesign-join` into it, then real model runs |

**Then:** Costudio (not started), the QA cycle, the comparison tasks, `fretboard-guards`, the Linux repeat of CI, one GitHub CI run, and going live. The Linux repeat needs Docker, which is off: start it only when the user says so.

**Runners** (in `~/Downloads/codoptic-agent-bench/tools`): `tic-ledgers.mjs` (120 files, adds them up itself), `tic-sources.mjs` (opens every address and looks for the quote), `tic-memory-live.mjs` (says facts, corrects them, asks), `codesign-live.mjs` (design briefs). All use free models and their own state folder and port.

## A. Waiting on the user
- **Browser extension:** reload it on the extensions page to get 1.5.2, then share a tab with it. The demonstration recorder needs that.
- **Voice:** talk to Tic and speak over its reply, since the fix.
- FreeRouter's Vercel deployment answers 402 (billing). Cursor and Grok Build sign-in. Trying Tic on the phone.
- Slack is on hold: the user has no Slack account.

## B. Open work
1. Run `fretboard-guards` again on the current build (`re-bench.ts run --spec-from cmp1-pooled`). Last score 74 of 122; target 116 within 45 minutes.
2. Repeat the comparison tasks two more times (`scripts/agent-bench/external.ts` for the other agents). One run each cannot separate agents one task apart.
3. "Add caching." is edited without asking, although the prompt says to ask. OpenCode on the same model asked.
4. A fix that said to touch nothing else still got a test file.
5. Codoptic is slower than OpenCode on the same free model. Find which steps cost the most.
6. Talk mode: most noise no longer becomes words, but knocks, typing and music can still come back as "Thank you."
7. Gaps 2 and 7 to 9 in `reports/Agent harness gaps December 2026.md` (approvals that wait for ever, compaction handoff, prompts in piped commands, the retry header).
8. Compaction still writes a no-match search as failed. Cosmetic.

### Older items, not checked
- Making or editing agents from `/agents`; `/rename <name>` and `/branch <name>` with the name given.
- Tool-server sign-in against a real server. On the phone: saving a model key, and the terminal with a real iPhone keyboard.
- Alert mail over about 5 MB blocks parsing. Grok parent links are tested on made-up data only.

## C. Engineering hygiene
- About 285 lint warnings (13 can be fixed automatically).
- CI is pinned to `ubuntu-24.04`. Upgrade Playwright to a version that supports 26.04, then unpin.
- `npm audit` reports two DOMPurify findings inside `monaco-editor`; the vulnerable option is unused.
- Local Node is 24, CI and the README minimum are 22. Check Node 22 in a Linux container when touching command output or dates.

## How to run things

**Repeat CI on this Mac before spending a run.** Use a `node:22-bookworm` container with `--init --cpus 4`, the repository in a normal user's home folder (not root's), plus `ripgrep`, `lsof` and Playwright's Chromium. Then `npm test`, `npm run build`, `npm run test:e2e`. As root, or without `--init`, about 26 tests fail for reasons that are not faults.

**Put a build live** (only when no run is working):
1. In a separate worktree at `origin/main`: `npm ci` if dependencies changed, then `npm run build`.
2. Update the main checkout, with `npm ci` there too if dependencies changed.
3. Stop the process listening on 3230 (check it is yours with `lsof`).
4. `rsync -a --delete --exclude /dev --exclude /cache` the build's `.next/` to the main checkout's `.next/`.
5. In `.next/required-server-files.json` and `.js`, replace the worktree path with the main checkout path.
6. Start `node scripts/local-server.mjs start -H 127.0.0.1 -p 3230` from the main checkout, in its own session.
7. Check `/ /code /diagram /runs /settings /analytics /tic /phone` return 200.

**Grade a benchmark:** `npx tsx scripts/agent-bench/re-bench.ts grade-b writer-system <folder>`, on a copy.
