# Takeover: next steps for the coding agent

_29 December 2026. Background, rules and decisions are in [handoff.md](handoff.md). Read its section 2 (standing rules) before you touch anything._

## First ten minutes

```bash
cd ~/Downloads/codoptic-verify && git fetch && git status -sb && git log --oneline -5 origin/main
gh run list --repo Codoptic/Codoptic --workflow CI --limit 3
lsof -nP -iTCP:3230 -sTCP:LISTEN
```
Expected: CI green on the newest code commit, the app listening on 3230. Start a new journal in `.goal-loop/` (never commit it).

## A. Immediate items

1. **Grade the long mission** `goal-long3`. It is `waiting` after 429 errors. The user's standing instruction: grade when it ends, and do not resume it without asking. Ask whether to resume or grade as is.
   - Grade: `npx tsx scripts/agent-bench/re-bench.ts grade-b writer-system ~/Downloads/codoptic-agent-bench/goal-long3`. Best earlier score 102/199; Claude Code 180/199.
   - State: `~/Downloads/codoptic-agent-bench/goal3-state/_goals/`. The server on 3208 is already stopped.
2. **Bring the main checkout up to date** (`~/Downloads/projects/Codoptic`). Its uncommitted files are not from this session, so ask the user first:
   - `components/diagram/RenderErrorBanner.tsx` and its new test (Split Layer icon; `bdcd8339` on `main` already does this, so the local copy is probably stale).
   - `AGENTS.md` (block re-added by `next dev`), `docs/architecture/agent-bench.md` (5 lines on stopping bench servers, worth committing), `handoff.md` (one changed line under "Not done", which will conflict with the new file).
   - Untracked: `reports/`, `research_notes/`, `scripts/agent-probes/results/`, `lib/layout/__tests__/zz.tmp.test.ts`, `.vitest/`.
3. **Keep `main` checked.** Run `gh workflow run CI --repo Codoptic/Codoptic --ref main` after each push. Ask the user whether CI should also run on every push to `main`.

## B. The long goal: open items

Contract: `.goal-loop/harness-horizon-contract.md` (main checkout). Verify each item against current code before offering or building it; the notes are older than the code.

### B1. Questions to put to the user (nothing built until answered)
- **Orbyn Engineer:** adopt, skip or later for each feature. No record of an answer exists. Start from `research_notes/Harness horizon round/orbyn.md`. Ideas only: its licence (PolyForm Strict) forbids copying source. The user asked for several rounds.
- **Tic extras:** Keep/Forget on learned facts, demonstration skills, Slack, bot-to-bot handoff (`tic_rivals.md`).
- **`/code-review --fix`** (apply findings) and **`/output-style`**.
- **Effort levels** (low, medium, high) for native runs. `ThinkingToggle.test.tsx` currently pins `/thinking`.

### B2. Harness and sub-agents
- Prove helpers behave as durable chat sessions end to end with a real model: streaming, follow-up messages, keeping on until the task is done, and resuming after a server restart. Unit tests exist; live proof is missing.
- Prove one run longer than two hours, and a mission that spans a restart and a provider outage.
- The goal judge has accepted work with faults (MusicXML: "met" at 15 of 21 outside checks).
- The independent check once reported a likely mistaken fault; keep checks tied to quoted requests.
- A run stopped by 429 from the independent check waits for a person. Consider automatic retry with backoff, and ask the user before changing that policy.
- Run live model probes for the newer hooks and commands.

### B3. Benchmarks and speed
- Coding time was 2 to 6 times Claude Code's. Read a trace turn by turn before changing anything.
- Run `fretboard-guards` three times once DeepSeek answers again (`re-bench.ts run --spec-from cmp1-pooled`). Target: 116/122 within 45 minutes.
- Slow NVIDIA replies are not detected.

### B4. UI
- Per-theme visual pass for Analytics animated themes.
- Analytics filters take one row each on a narrow window.
- Remaining text buttons are mostly Save, Cancel, Approve, Decline and each page's main action. PlanSheet "Not now" keeps words on purpose.
- A full desktop and phone design review at 360, 390 and 1440 px, light and dark, with `frontend-skill` or `design-taste-frontend`.
- See the research report titles with Markdown on the live app once a report exists.

### B5. Older items, status unverified (check first)
- Git conflict and rewind screens; tool-server resources in the `@` picker; memoised checks; split view.
- Making or editing agents from `/agents`; `/rename <name>` and `/branch <name>` with the name given.
- Tool-server sign-in has never been tried against a real server.
- On the phone: saving a model key, and the terminal with a real iPhone keyboard.

### B6. Alerts, usage and mail limits
- Messages over about 5 MB still block parsing.
- Grok parent links are tested on made-up data only.
- Replies to alerts sent before the reply codes were added still reach Tic.

## C. Engineering hygiene

- 276 lint warnings remain (13 auto-fixable).
- CI is pinned to `ubuntu-24.04`. Upgrade Playwright to a version that supports 26.04, then unpin.
- Load-sensitive tests: `goalMode`, `screenCheckSite`, `soak/longRun`.
- `npm audit` reports two DOMPurify findings inside `monaco-editor`; the version is pinned there and the vulnerable option is unused.
- The local Node is 24; CI and the README minimum are Node 22. Behaviour differs (`node --test` output, month names, `sqlite`), so check Node 22 in a Linux container when touching command output or dates.

## D. Clean-up that needs the user's yes

- 19 `worktree-agent-*` branches: check each commit is replaced on `main`, then ask to delete.
- `.claude/worktrees/agent-a724dd85e7a8068f1` has an uncommitted change in `SearchSettings.test.tsx`.
- `/private/tmp/codoptic-side` is a prunable worktree entry from a side chat.
- A Docker container named `codoptic-ci` was created by another session; find its owner before removing it.
- `lib/layout/__tests__/zz.tmp.test.ts` is a leftover.
- Waiting on the user only: FreeRouter's Vercel deployment answers 402 (billing); Cursor and Grok Build sign-in; trying Tic on the phone.

## How to run things

| Task | Command |
| --- | --- |
| Tests on the Mac | `env -u GIT_CONFIG_COUNT -u GIT_CONFIG_KEY_0 -u GIT_CONFIG_VALUE_0 npx vitest run --maxWorkers=4 --testTimeout=120000` |
| Static checks | `npm run typecheck && npm run lint && npm run check:cycles` |
| Browser smoke | `npm run build && npm run test:e2e` |
| Linux rehearsal | `node:22-bookworm` container with `--init`, a non-root user, `ripgrep lsof unzip python3`, Chromium and a git identity |

**Put a build live** (only when no run is working):
1. In `~/Downloads/codoptic-split-layer`: `git checkout -B split-layer-icon origin/main && npm run build`.
2. Stop the process listening on 3230 (check it is yours with `lsof`).
3. `rsync -a --delete --exclude /dev --exclude /cache` its `.next/` to `~/Downloads/projects/Codoptic/.next/`.
4. In `.next/required-server-files.json` and `.js`, replace the worktree path with the main checkout path.
5. Start `node scripts/local-server.mjs start -H 127.0.0.1 -p 3230` from the main checkout, detached into its own session.
6. Check the pages listed in `handoff.md` section 4.

Dependencies changed since the main checkout's last install would need `npm ci` there first.

## Definition of done for the long goal
Every "Done when" line in the contract is met or has the user's decision to drop it; tests that fail without each feature exist; `tsc`, the full suite, build and CI pass; live checks not run are reported as unverified.
