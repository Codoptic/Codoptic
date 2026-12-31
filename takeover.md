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

**Live since 31 December 2026, 19:20:** port 3230 runs the build of `92bd5872`. GitHub CI passed on `a6cfa4bc`, which differs from it only in tests, the CI file and this file.

**On `main`:** helpers that survive a restart, best of several tries, saved workflows, run control from the terminal, issue to pull request with proof and watching after the merge, pictures, documents, folder tidying with undo, more watches and meeting notes, agents made from a description, the Plugins page, answering from the phone, pointing at the preview, the ask-from-anywhere box, Codesign, and Costudio with still pictures, a voice, composed music and real moving clips.

- **Clips** need Apple silicon with 32 GB or more, and one 24 GB download that the person starts on the page. A 4-second clip took 7 and 8 minutes in two trials and uses about 25 GB of memory. Making, stopping, playing, exporting and going back to the still were all seen working through the page. The download from inside the app has **not** been tried: the trials used a copy already on the disk.
- **Documents** name the claims the person never gave: a model gives a verdict on every line (`lib/codesign/agent/claim-check.ts`), and the reply lists what is new. Free models still write such claims into files, so the reply is a warning, not a guarantee.

**Release steps**
- [x] Full tests in three parts, with `CODESIGN_ALL_THEMES=1` (19,273 passed; one timed out on a busy Mac and passed alone)
- [x] Merge to `main` and push (`cbb24456`)
- [x] `tools/ci-linux.sh` on the final code, `92bd5872` (it takes a branch name): every CI step passed
- [x] GitHub CI, passed on the third run (`a6cfa4bc`, seven minutes). The first failed on two dependency cycles (fixed in `92bd5872`). The second hit the 20-minute limit with half the tests done, so the tests now run in four parts side by side
- [x] Build in `~/Downloads/codoptic-tk/live`, browser smoke test, then `tools/golive.sh`

**Known fault in this build:** the note the main agent gets after every helper says "Checks: none recorded." even when checks ran (`subagentRunner.ts`, a fixed sentence since `dfccf546`). It is first on the harness round's list.

**Trials on free models** (in `~/Downloads/codoptic-agent-bench/tools`): `docs-live.mjs` (six documents, look at every page), `costudio-full.mjs` (a film from one sentence), `clip-page.mts` and `clip-view.mts` (make and play a clip through the page), `codesign-live-n.mjs` (a deck several times), `tic-ledgers.mjs`, `tic-sources.mjs`, `tic-memory-live.mjs`. Each uses its own state folder.

**Learnt this round**
- Asked only for a list of problems, a free model answers "none" (9 of 9 times on pages full of them). Ask for a verdict on every line.
- Anything a forgiving step drops is a lost fact. A brief lost its three facts, a flyer its date and a deck its cost table, each reported as "Checks passed". Say what was left out.
- A free model writes good words and poor layouts. Code picks the layout; the model only fills it.
- Builders test against fakes. Every feature that touched a real program (Calendar, video, LibreOffice) had faults that only a real run showed.
- Tests must never use the real `~/.codoptic`. Two did, and emptied the user's list of tool servers for all projects.
- Never stop programs by name. A builder's `pkill` took down about 190 programs, this app and Docker among them.

## A. Waiting on the user
- **Browser extension:** reload it on the extensions page to get 1.6.0. Pointing at the preview and the demonstration recorder need it.
- **FreeRouter:** off since the Mac restarted. Starting it opens a public link to the Mac, so the user starts it (`pnpm remote:start` in its folder). NVIDIA's free models work meanwhile.
- **Tool servers for all projects:** the list was emptied by our tests. If the user had one there, it has to be connected again.
- **Voice:** talk to Tic and speak over its reply, since the fix.
- FreeRouter's Vercel deployment answers 402 (billing). Cursor and Grok Build sign-in.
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
9. Documents: a flyer's place is small and easy to miss; slides with little to say are more than half empty; a report asked for four pages from two facts comes to two.
10. Costudio: a clip waiting for set-up is lost when the page reloads; the movement does not always follow the words.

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

**Repeat CI on this Mac before spending a run.** Use a `node:22-bookworm` container with `--init --cpus 4`, the repository in a normal user's home folder (not root's), plus `ripgrep`, `lsof` and Playwright's Chromium. Then every step of `.github/workflows/ci.yml` in its order: `npm run typecheck`, `npm run lint`, `npm run check:cycles`, `npm test`, `npm run build`, `npm run test:e2e`. A run was lost on 31 December because the first three were left out. As root, or without `--init`, about 26 tests fail for reasons that are not faults.

**Put a build live** (only when no run is working):
1. In a separate worktree at `origin/main`: `npm ci` if dependencies changed, then `npm run build`.
2. Update the main checkout, with `npm ci` there too if dependencies changed.
3. Stop the process listening on 3230 (check it is yours with `lsof`).
4. `rsync -a --delete --exclude /dev --exclude /cache` the build's `.next/` to the main checkout's `.next/`.
5. In `.next/required-server-files.json` and `.js`, replace the worktree path with the main checkout path.
6. Start `node scripts/local-server.mjs start -H 127.0.0.1 -p 3230` from the main checkout, in its own session.
7. Check `/ /code /diagram /runs /settings /analytics /tic /phone` return 200.

**Grade a benchmark:** `npx tsx scripts/agent-bench/re-bench.ts grade-b writer-system <folder>`, on a copy.
