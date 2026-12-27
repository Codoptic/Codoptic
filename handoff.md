# Handoff: Codoptic (production quality, browser and Mac control)

_Written: 28 December 2026. Updates the 27 December handoff (in git history). Focus: general continuation._

**Start here:** the five features of 27 December (Analytics, other coding agents, their gaps, coding quality, long missions) are built and live; decisions are in `.goal-loop/five-features-contract.md`. What is left is in section 6.

## 1. Goal & Scope
- Bring Codoptic to commercial quality, measured against Claude Code and Codex CLI, and let its agent use real browsers and Mac apps. No built-in browser.
- Contracts and journal: `.goal-loop/production-contract.md`, `.goal-loop/production-journal.jsonl`, `.goal-loop/browser-contract.md`.
- Working rules: push finished work to `origin/main` without asking; no attribution trailers; stage by name (another session works on local models in this checkout); ask before each FreeRouter production deploy and before downloading anything not yet approved.

## 2. Current State
- Since the last handoff: conversation-first Code Space, four-place menu, requirement checklist, bugs reproduced first, screen checks, background helpers, crash recovery, pause all, health check, sqlite store, phone decisions through ntfy, stacked slash skills, folder and branch menus, voice input.
- Browser control: extension in `extensions/browser`, helper `extensions/browser-host.mjs`, server side `lib/browser-bridge`, tool `user_browser`, Settings > Browsers with a picture guide and a zip download. Proof: `npx tsx --tsconfig tsconfig.json scripts/live/browser-probe.ts chrome|edge|brave`, 48 checks each on hostile and awkward local pages. The user's own Chrome is connected and has run a task; Safari passed 10 live checks (`scripts/live/safari-probe.ts`; no pictures there, by design). One full journey with a real model: it read the page, ignored a planted instruction, asked before the click, and nothing happened when declined.
- Mac apps: `extensions/mac-helper/main.swift` (built on the Mac by `swiftc`), `lib/mac-control`, tool `computer`, Settings > Mac apps. Installed as `Codoptic` in Applications. Live in TextEdit: every check of `mac-probe.ts --use` passed twice, and the user's Esc-twice stopped it. For shortcuts, clicks and greyed-out menu items the app comes to the front for a moment, because macOS switches those off for apps behind another.
- Alerts: a real approval email was answered from the user's phone and the run carried on. Answers are named Approve, Decline, Stop and Other (user's wording). Settings > Alerts lists what was sent and what the mail server said (`lib/alerts/sentLog.ts`).
- Uncommitted on purpose: `AGENTS.md`, `docs/architecture/agent-bench.md`, `reports/`, `research_notes/`, `scripts/agent-bench/results/`, `scripts/agent-probes/results/`.

- Phone access: `lib/remote` (gateway on 127.0.0.1:3290), `components/phone`, a Cloudflare tunnel and a forwarding Worker (`scripts/remote`). One-time pairing, then a passkey. Used by the user on their own phone. A restart of Codoptic locks the phone.
- Photos and files sent with a message show in the chat on phone and Mac (`lib/remote/attachments.ts`). The agent sees them as `@attached/...` and copies them with `create_files` `copyFrom`. Checked on a simulated phone; the user has not confirmed it on theirs.
- Runs can sleep and wake themselves, see and message each other, and be scheduled. Tool servers have sign-in, plugins are used once approved, and search takes the user's own keys. Sign-in has not been tried against a real server.
- Every code run is checked by an independent tester that sees the request, not the agent's tests (`lib/code-space/runtime/independentTests`).
- A goal starts from its facts and a checklist. When it is stuck, it starts again from a summary and is told which tests fail (`run/goalDriver.ts`, `startAfresh` in `codeAgentLoop.ts`). Unit-tested only; no live goal has used it yet.

### 27 December: the seven-part request
- Phone (`components/phone`): sessions by their own names with search and archive, a new session that opens as a chat (folder explorer over the Mac, new project, branch, mode, model), slash commands, research reports. Live; the user said it works well.
- Agent: worktrees and pull requests, deep research run by Codoptic with claims checked against sources, reverse engineering (`own readers`, then REA), helpers with lanes that report and ask, tool servers with sign-in and plugins, a live browser view, monitors, a loop journal and waits that survive a restart.
- The person's own messages are kept in the app's state (`personMessageLog.ts`) and copied into `.agent/` only when a summary has no room for them. Removing a session from the phone deletes its history for good; archiving keeps it.
- Tests: about 6,575 passed, 2 skipped, type check and build clean at c9d2d1d, which is live.
- FreeRouter's Vercel deployment and the live dls site answer 402 `DEPLOYMENT_DISABLED` (billing; only the user can fix it). Meanwhile FreeRouter runs on this Mac at 127.0.0.1:3400, set by `FREE_ROUTER_BASE_URL` in `.env.local`. Codoptic starts it from `FREE_ROUTER_PROJECT_DIR` when it is not running and stops only the one it started (`lib/agent/freerouter/localServer.ts`); proven live: it answered 21 s after my own copy was stopped.
- Not finished: conflict and rewind screens for git, tool-server resources in the @ picker, servers described by an OpenAPI address, memoised checks, a headless mode, split view.
- REA works: Node 24.24.0 is in `~/.codoptic/tools/node-24.24.0`, used for REA only. The Mac's own Node is unchanged.
- Very large folders: a session in ~/Downloads (897,000 files) ran the server out of memory. The first look now ranks at most 40,000 files and reads at most 6,000 for importers. Tried on 300,000 files: 17 s, 554 MB at most.
- After a restart, a session whose conversation never heard its request is given it again (`restartMessage` in `goalResume.ts`). Before, it was told only to carry on and went looking for work in another project with Full Access.
- Going back to a message uses `POST /api/code-space/sessions/<id>/rewind`, so the agent's memory is cut with the files, and the mission, requirements, to-dos, person's messages and loop journal go back too (`sessionRecords.ts`). Tried in the page across a server restart: the agent named only the request that was left.
- A skill from the person's own folder is used from a temporary copy, because the shell may not touch `~/.codoptic`.

### 27 December, evening: the phone does what the laptop does
- The user's decisions: a terminal with no check beyond unlocking; every file action; commit, push and pull requests (never forced, the default branch asks first); models, alerts, schedules, tools and API keys. Browser and Mac-app settings, and adding or approving anything that runs code, stay on the Mac.
- Questions: all of a run's questions in one sheet, in any order, with own words or "You decide", checked before one Send (`QuestionSheet.tsx`, act `answers`). The session then shows the answers, not the request again (`said` on the run record).
- Sessions: go back and edit, branch, queued messages, copy, share, pin, `/` commands and skills, `@` files, mode, model and thinking for the next message, notes to helpers, approvals for the rest of a run or always (`lib/remote/goBack.ts`, `components/phone/RunScreen.tsx`).
- A project's files, git and terminal: `components/phone/project`, `lib/remote/projectFiles.ts`, `projectGit.ts`, `terminal.ts`. Settings: `components/phone/settings`, `lib/remote/settings*.ts`.
- A model key saved from the phone is kept in `~/.codoptic/providers/keys.json` and used after the ones in the environment. Changing keys, or where alerts go, needs the passkey each time.
- The agent is told today's date (`runtime/today.ts`). It was not before, and wrote 2025 dates.
- Going back on the Mac also cuts the copy that a phone or email reply goes on from. It did not before.
- Tried live on simulated phones (390 dark, 360 light): questions, queue, going back, branching, edit and save, a suggested commit message, commit, terminal, each settings page. A push to a throwaway remote works from the phone and asks before the main branch. Not tried live: saving a key, a real iPhone keyboard in the terminal.

### 27 December, night: plans, copies, research, tool servers
- Plans on the phone and Mac: comment on one step or all, send the comments, get a revised plan, build it, also in its own copy of the project. A copy is merged or dropped from the session; once merged it is no longer offered (`toMerge`). Pins are shared by Mac and phone. The whole path was run live at 390 dark and 360 light (`tools/plan-photos.mjs`).
- Research (`lib/research`): "Sources disagree" lists values that measure the same thing and differ (`checkedConflicts`); a report cut off by a restart carries on by itself, at most three times, and an older one has "Carry on". Nemotron sometimes sends its answer twice in one reply: the last whole report is kept (`oneReport`), and the first whole JSON object (`parseJsonObject`). Before, the page showed the report twice and the comparison was lost.
- Tool servers use `@modelcontextprotocol/client` 2.6.0 (2026-07-28 and 2025-11-25). Their prompts are in the `/` list on Mac and phone once a run has connected them; `@server:uri` can be typed. A server is approved on its row in Tool servers, after its configuration is shown, for exactly that configuration (`approveShownMcpServer`). Before, a card missed during a run never came back. The phone says where to approve it.
- The first question of a run is checked once against the person's own message before it is put to them (`askChecked`).
- A requirement can cite `npm test` when it ran as `NODE_OPTIONS=... npm test` or inside an earlier pipe of the line (`commandProof.ts`). Before, a rebuild with every check passing was refused 18 times and ended "needs review". A failure in an earlier pipe of a line is now seen as a failure.

### 27 December, late: several agents at once, reviews, desktop
- A pull request was opened from a simulated phone on a real private GitHub repository (`codoptic-pr-test`, PR 1, the user's to delete). The list shows only what the branch adds.
- Desktop: the first page lists sessions to pick up; Tool servers has two tabs; the work panel stays closed until it has something; Skills can be searched; a run's name on Runs opens its conversation.
- Helpers asked for in one turn ran one after another, because a check for the person's hooks was true for everyone (`prefetchReads`). Ten helpers on ten modules: 587 s before, 326 s after, 8 and 10 of 10 right (one run each).
- Two conversations editing one file no longer undo each other: a write that would take out another session's lines is held once and says whose they are (`runtime/othersWork.ts`). Before, two functions were lost while both runs said "verified".
- A server killed while ten helpers worked: the run carried on by itself and finished; helpers that had not reported were started again.
- A clean JavaScript or TypeScript edit was followed by an 8 s wait for the language server; now it is asked directly (`lsp/client.ts`).
- Reviewers get each check's result and end once their verdict is recorded. An edit that drops an export says so once (`exportedByFile.ts`).
- The independent check (`runtime/independentTests/tester.ts`): comments are demands only when the request leaves the work to them, and then as they were before the run; demands no call can show are left out; a list of points that arrives cut off keeps its whole points. A fault now needs two readers who each read the output afresh. Asked to refute a complaint, the model dismissed 7 of 12 true ones; afresh it found 12 of 16 and raised none of 16 false ones. Live on ten small modules: a copy with three faults was caught 3 times in 3, right copies passed. Measure it with `scripts/live/independent-tester.mts`.
- Diagrams: lines go round boxes, their own two included (`lib/render/edgePath.ts`), a line from a box to itself is drawn, a group is wide enough for its title, and group names stay whole and in view from far away. elkjs does not turn a minimum size with a top-to-bottom picture, so `elk.ts` sets it on the other side.
- Three reviewers attacked the day's changes. Fixed from that: a read sent after an edit in one turn showed the file before the edit; another conversation's lines were held once per file instead of line by line, and a changed operator was not noticed; the check lost whole last points and late demands, and one call reading the author's own words could clear a confirmed fault.
- An edit to a file that changed since it was read is applied when its words are there exactly once. A whole-file rewrite is still refused.
- Live since 20:45: `8f0380c`, 6,692 tests passed, 2 skipped.

### 28 December: Analytics, other coding agents, missions, coding quality
- Analytics (`components/analytics`, `lib/analytics`): a fifth place on the Mac and under More on the phone. Eight themes, Basic first in the list, Snake Crawl on first opening. All show the same counts, with a table. Counts outlive a deleted session; money shows only where a price is known.
- Other agents (`lib/agents/outside`): Claude Code, Codex, Antigravity and OpenCode have their own adapters; Cursor, Grok Build, Copilot, Gemini, Goose, Kilo and others share one for the Agent Client Protocol (`acp.ts`, table in `acpPrograms.ts`). The person adds any other by its command in Settings > Agents, on the Mac only. The first four each did a whole live run; a session passed from Claude Code to Codex and kept its context. Cursor and Grok Build: signed out, so not tried live (user: later). Copilot and Kilo: opened only.
- Each agent works in its own copy of the project. Full Access covers them too (user's choice); otherwise guarded. Codoptic never reads a sign-in.
- Plan use and resets per agent, alerts at 80% and 100%, budgets per model by day, week and month (off by default).
- Missions: a document in `.codoptic/missions`, checks the agent may add but not weaken, a loop journal, waits and monitors, a ten-day simulation. The Mac stays awake by default (Settings).
- Coding quality: test results reused while files are unchanged, related tests first, an unsteady test repeated once, linters of files that import a changed one, `merge_state` (see, finish, cancel a merge), a long command goes on in the background at its limit, named documents kept through compaction, stacked copies (`copyFrom`), `codoptic exec --no-server` for CI (`docs/headless-ci.md`), review rules measured on past changes (`npm run eval:review`).
- Commits Codoptic makes in a copy skip git hooks on purpose: the run could have written the hook, and that commit is made outside its sandbox. Do not change this.
- The independent check looks up in the project what a rule depends on, and its readers see the document's words, not a guessed outcome. On a right rebuild it had called 2 of 48 points wrong, both falsely, before each of those two changes.
- A conversation started on the phone with another agent kept its name on the Mac but went on with Codoptic. Fixed (`sessionFromElsewhere`).
- Live: `01ea892`, 7,309 tests passed, 3 skipped.

### 28 December, late morning: speed, the check and loop guards
- Live and on `origin/main`: `1c0997aa`. 7,362 tests passed, 3 skipped; type check and build clean.
- NVIDIA refused about 80% of requests to Nemotron 3.5 Super VL that morning. Qwen4 35B (same keys) answered every one. The model order is unchanged: one benchmark with Qwen first was not clearly better. `FREE_ROUTER_MODEL_LADDER` sets it for a test server.
- The independent check: probes use real example calls from the spec and project (`knownCalls.ts`), and points from the request carry the spec's own section. False findings on six saved rebuilds went from 8 of 15 to 2 of 5. Trial: `codoptic-agent-bench/tools/spec-tester/trial.sh <label> <model>`.
- A command repeated with the same result is now blocked (`repeatGuard.ts`); one had run about 90 times in a dls rebuild.
- A mission check that was not run no longer counts as passed.
- Committed after going live, so not live yet: `26165a25` (Lap Race standings names).
- Gap audits are in `research_notes/Gap round 5/`. Checked and still open: an outside agent's process survives a Codoptic crash; an outside agent that reports no usage looks unused; a changed test expectation only reminds the agent.

## 3. Key Decisions
- Full Access is agreed to once and then never asks (`~/.codoptic/access.json`). Outside it, only big deletions and risky steps ask. A few commands are always refused.
- A goal or self-waking run ends when the work is done, not on a time or budget. Paid providers keep their dollar limits. Messages between runs are delivered at once and can approve nothing.
- Search: the user's own keys, FreeRouter, SearXNG in Docker (`codoptic-searxng`, this Mac only) and DuckDuckGo, which is on by the user's choice. On this network DuckDuckGo's hosts time out. Never work around a bot check. Measured: FreeRouter 20 of 20 questions (2.6 s), SearXNG 17 of 20 (0.4 s).
- No spending cap on paid providers, and email or ntfy may approve critical actions: both asked again on 27 December, both kept as they are. Do not ask again.
- A pull request Codoptic opened may be repaired by it (3 tries per problem). It never merges and never force-pushes to main.
- Restart the user's Codoptic only between runs, and never run `next build` in this checkout while it is serving from `.next`.
- An email reply may approve anything, critical commands included (user's choice). Only the newest mail stamp proves the sender.
- Code on the command line (`node -e`) runs unasked in the sandbox with the network off. Approving it used to run it outside the sandbox. A secret file it names still asks. `lib/code-space/runtime/shell/policy.ts` (`offlineInstead`). The user confirmed this on 25 December 2026.
- Pictures are described once by `fr-vision` and go on as text, so the strong model keeps the run. `lib/agent/providers/picturesAsText.ts`.
- A model that can think out of sight is cut off after 120 s of silence and asked again with thinking off. `silentThinkingMs` in `openaiCompatibleProvider.ts`.
- Run records live in the run index (`runIndex.ts`). The server store's `runs` list was never written to and is gone; several features had read it and failed quietly. Projects opened in the app live in the browser (`lib/code-space/persistence.ts`), not the server's project list.
- Browser (user's choices, 25 December): reading and opening never ask; a click, typed text, choice or key asks, at every level. The person may allow one site for one run (26 December); sending, buying, deleting and posting still ask (`tools/bigStep.ts`). Safari goes through Apple scripting, off by default. Firefox is left for later.
- Mac apps (user's choice): each app allowed once per conversation, to look or to use. Password managers, money apps, terminals, editors, Finder, System Settings and browsers are refused. Esc twice stops it.
- Brave reads the helper file from Chrome's folder, not its own, so the two share one file (`lib/browser-bridge/paths.ts`).
- Codoptic may not be shown inside another site's page (`next.config.mjs`), and the extension will not read or use Codoptic's own page: approvals are given there.

## 4. Benchmarks (rebuild from the pooled spec)

Codoptic on Nemotron Super VL, two tasks at a time, 30-minute limit. "After 1" is `b99f4da`; "after 2" is `1a20743`, with the silence limit.

| Module | Before | After 1 | After 2 | 25 Dec, `2734740` | Claude Code (haiku) | Codex (gpt-6-luna) |
|---|---|---|---|---|---|---|
| writer-score | 15/15 in 1,542 s; 15/15 at the limit | 15/15 in 843 s; 15/15 in 1,534 s | 15/15 in 1,317 s; 15/15 in 1,004 s | 15/15 in 1,614 s; 15/15 in 1,487 s | 15/15 in 261 s | 15/15 in 94 s |
| dls-optimize | 19/19; 19/19 (both at the limit) | 0; 19/19 (both at the limit) | 19/19; 17/19 (both at the limit) | 19/19; 19/19 (both at the limit) | 19/19 in 249 s | 19/19 in 188 s |
| fretboard-guards | 101/122 (DeepSeek, 24 Dec) | not run | not run | not run | 116/122 in 812 s | 66/122 in 581 s |

- The 0 was four requests in a row that ran to FreeRouter's 278 s limit with nothing sent. The silence limit fired once in each of the four "after 2" runs, and each recovered.
- Model replies are 91 to 95% of the time in "after 2" (58 to 85 turns), so the remaining gap is turn count and model speed.

**27 December, build 48fd7bc** (Nemotron Super VL, 30-minute limit, two runs each; before the last merges):

| Module | Codoptic | Claude Code (haiku) | Codex (gpt-luna-6) |
|---|---|---|---|
| writer-score | 15/15 in 846 and 507 s (c622c77: 768 and 1,351 s) | 15/15 in 191 and 222 s | 15/15 in 107 and 136 s |
| dls-optimize | 19/19 in 1,690 and 1,801 s (c622c77: 1,801 and 1,782 s) | 19/19 in 333 and 346 s | 19/19 in 265 and 284 s |
| fretboard-guards | 79 and 85/122, both cut off (c622c77: 26 and 75/122, cut off; in the 26, one regular expression without its `g` flag failed at least 49) | 107 and 115/122 in 782 and 858 s | 60 and 73/122 in 334 and 428 s |

**27 December, evening** (one run each, same pooled specs): Claude haiku 15/15 in 256 s, 19/19 in 344 s, 107/122 in 770 s. Codex 15/15 in 93 s, 19/19 in 212 s, 61/122 in 325 s. Codoptic 15/15 in 799 s and 19/19 at the limit, on the build before the proof fix. Stopping a talking reply at 3,000 instead of 6,000 characters, or asking every reply to act, saved nothing (1,742 and 1,800 s): the time moves to more replies. In a 29-minute run, 19 minutes were writing and debugging, 2 went on refused proof, 8 on checks and reviews.

Quality is level on the small modules and between Codex and Claude on the large one. Time is still 2 to 6 times Claude's.

## 5. Gotchas and open items
- **A check of ours damaged a real project (26 December, `dls`).** The independent check listed "demands" read out of function names, and the agent changed `statValue` and pushed it. Undone with the user's approval (`dls` 8c62a9d; two players shown again). Since `d224eda` every point must quote the request (`saidIn`, checked in code) and a fault the code already had counts only when the request asks for that to change (`asBefore`). Replaying the same request finds nothing to check, twice. Still imperfect: on the MusicXML mission one of two faults it reported looked mistaken.
- The browser trial (`screenCheck/useFeature.ts`) gives each thing asked for its own page and about 16 steps, and "works" needs the result on record. Three copies of one project: both planted faults found, nothing wrong said of the good one.
- After a restart a run knows which tests it wrote (`createdFiles` from the ledger). Before, a goal stopped to ask about its own failing tests.
- When another session has unfinished files in this checkout, build the commit in a clean worktree, copy its `.next` here (keep `dev` and `cache`) and correct the folder in `required-server-files.json` and `.js`. The previous build is in `~/Downloads/codoptic-agent-bench/tools/next-backup-5c6e003`.
- The MusicXML goal ended "met" at 15 of 21 outside checks (earlier missions 5, 11, 5): the goal judge still accepts work with faults.
- DeepSeek V4.1 Flash is listed again but answers 429 (quota used up), so `fretboard-guards` cannot be compared with Codoptic's earlier 101/122.
- A run can announce a tool call and make none ("OK calling edit_file now:"). Such replies are cut, and the next one must be a call (`repeatedReply.ts`, `mustAct`).
- NVIDIA drops large tool-call arguments, so file text is sent as a plain reply between `@@FILE_TEXT@@` and `@@END_OF_FILE@@`.
- With thinking off, Nemotron sometimes reasons aloud for 20,000 characters, hits the reply limit and starts again.
- Unverified: a proof check left open after two send-backs ending in `needs review`; a run longer than two hours since these changes.
- `npm audit`: two findings, both DOMPurify inside monaco-editor. `npm audit fix` ran and changes nothing (the version is pinned there). The flaw needs `SAFE_FOR_TEMPLATES`, which is not used.
- Free models raced on 26 December: most ran out of quota or timed out, so the order stays DeepSeek, then Nemotron with thinking off.
- Nemotron is asked at NVIDIA first, with FreeRouter behind it (user's choice; `lib/agent/providers/freerouter.ts`, off with `FREE_ROUTER_NVIDIA_DIRECT=off`). NVIDIA started a reply in about 1 s, FreeRouter in 4 s; FreeRouter `a9aa992` (live) brought that to 1.8 s.
- A bench server restarted on the same state folder carries on the runs it was killed in, and they count towards the four-run limit. Use a new `CODOPTIC_STATE_DIR`, or stop them first.
- `sweep.mjs` in `~/Downloads/codoptic-agent-bench/tools` checks every page at five sizes, now also for controls cut off by their own box.
- Code Space's file tree lists everything except made folders such as `node_modules`, `.git` and `dist` (user's choice, 26 December).
- Decided against, on evidence: a model switch for empty replies (7 of 7,946 replies in the kept traces, nearly all cut off at the length limit), and key combinations in `user_browser` (a shortcut such as Cmd+Enter sends things, and changing the extension means every browser has to reload it).
- A `git add` with one bad path stages nothing. Next.js compiles `instrumentation.ts` apart from the routes: use `processShared` for state both need.
- Chrome cannot start the helper from a folder macOS protects (Downloads, Documents, Desktop), so a state folder there never connects. The default `~/.codoptic` is fine.
- Changing `main.swift` changes the app's identity, and macOS then asks for both permissions again: collect fixes and rebuild once.
- With Codoptic running, stop the dev server before `mac-probe.ts`: both use the same socket.
- Two tests time out when the Mac is overloaded and pass alone: `screenCheckSite`, `soak/longRun`.
- `lib/layout/__tests__/zz.tmp.test.ts` is a leftover the user can delete.

- The independent check may not run beside the reviewers: it writes its probes into the project and puts the original files back for a moment (`asBefore`).

## 6. Next Steps
1. Speed. Read a trace turn by turn before changing anything: on 26 December that showed searches without their lines, inputs dropped over a capital letter, scratch files sent to a writer, and remarks saved as source (`6fe862e`).
2. When DeepSeek answers again, run `fretboard-guards` three times (`scripts/agent-bench/re-bench.ts run --spec-from cmp1-pooled`).
3. Prove one run longer than two hours.
Definition of done: `fretboard-guards` level with Claude Code (116/122) inside 45 minutes.

### Background tasks, Claude's commands and Claude's skills (26 December, side chat)
- **Tasks tab** (`components/code-space/TasksPane.tsx`, `useTasks.ts`; `lib/code-space/runtime/taskBoard.ts`, `helperWork.ts`; `/api/code-space/tasks`): helpers, background commands and runs a conversation started, live. Open one for its steps or output, send a helper a note, stop one or all. It replaces `HelpersPanel`. A task the person stops is reported to the agent as stopped by them, so it is not started again.
- **App commands** (`lib/code-space/client/appCommands.ts`, `runAppCommand` in `AgentPanel.tsx`): `/btw /tasks /agents /subtasks /subtask /compact /context /usage /clear /resume /rename /branch /rewind /export /copy /diff /plan /init /memory /model /effort /permissions /mcp /skills /schedule /loop /simplify /config /stop /help`. They act at once and are never sent as text. A project or personal command of the same name wins.
- **Compaction by hand** (`contextControl.ts`, `/api/code-space/context`): between runs a model writes the summary; during a run the loop shortens at its next step.
- **Claude's skills** (`claudeSkills.ts`, `/skills`): copied into `~/.codoptic/skills` and `~/.codoptic/plugins`, never into the repo. Hooks, servers and symlinks are left behind. Tests must not depend on what is installed there.
- **Skill names are `pack:name`** (`liam-skills:qa-tester`, `axion-skills:signoff-skills`, `bmad:prd`, `vercel:ai-sdk`); the old `pack-name` still works. The model is told only each pack's name and count. It finds a skill with `read_skill {query}`, and a request that clearly fits one gets a line naming it (`skillHint` in `skills.ts`). Vocabulary matching decides that, so a poor suggestion can still appear.
- **Adding a pack from a folder:** `npx tsx scripts/skills/add-pack.ts <folder> <pack> --about "…" --version 1 [--prefix bmad-] [--leave a,b]`.
- **Projects set up for Claude Code:** `.claude/skills`, `.claude/commands` and `.claude/agents` are read once the project is trusted; a `.codoptic` file of the same name wins. Not taken over from a skill: model, effort, hooks, granted tools.
- **What a command leaves running** in its process group is stopped when the command ends, and the agent is told (`endLeftBehind` in `terminalTools.ts`). Before, `a && server & … kill $!` left the server up while the run reported it stopped.
- **Measured against Claude Code (haiku), five jobs, 18 checks:** both 18/18, measured just before the last two small fixes (`/loop`, a trailing `& echo $!`). Codoptic took 19 to 123 s a job, Claude 11 to 20 s. One run each, so times vary.
- **Not done:** a task list on the phone page; the side chat as a saved pane; sending a running command to the background by hand (Ctrl+B); going on with a finished helper after a restart; making or editing agents from `/agents`; `/rename <name>` and `/branch <name>` with the name given; `/add-dir`.

## 7. Relevant Files & Skills
- Inspect first: `lib/code-space/runtime/codeAgentLoop.ts`, `lib/agent/providers/openaiCompatibleProvider.ts`, `scripts/agent-bench/`.
- Skills: `continuous-refine-loop`, `qa-tester`.
