# Takeover: next steps for the coding agent

_30 December 2026. Background, rules and decisions are in [handoff.md](handoff.md). Read its section 2 (standing rules) before you touch anything._

## First ten minutes

```bash
git fetch && git status -sb && git log --oneline -5 origin/main
gh run list --repo Codoptic/Codoptic --workflow CI --limit 3
lsof -nP -iTCP:3230 -sTCP:LISTEN
```

CI is started by hand, once for each large batch, to save the free GitHub quota (the user's decision):
`gh workflow run CI --repo Codoptic/Codoptic --ref main`

## A. Waiting on the user
- **Slack:** create the app from the manifest shown in Tic, Settings, Slack; paste the bot token and the app-level token; then send Tic the pairing code.
- **Browser extension:** reload it on the extensions page to get 1.5.2.
- FreeRouter's Vercel deployment answers 402 (billing). Cursor and Grok Build sign-in. Trying Tic on the phone.

## B. Open work
1. Try Slack, the demonstration recorder and voice talk-over for real, once the user has set them up.
2. Prove one run longer than two hours, and a mission that spans a restart and a provider outage.
3. Run `fretboard-guards` three times (`re-bench.ts run --spec-from cmp1-pooled`). Target: 116 of 122 within 45 minutes.
4. The goal judge has accepted work with faults (MusicXML: "met" at 15 of 21 outside checks).
5. One store for Good and Bad marks: the Mac keeps them in the browser, the phone in the run's events.
6. A plain message for Mermaid diagram kinds that cannot be imported.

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
