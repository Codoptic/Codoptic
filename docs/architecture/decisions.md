# Architecture decisions

Short records of decisions made during the architecture revision. Each states the context, the decision, and what would reverse it. Evidence for the underlying gaps is in `00-gap-register.md` and the `audit-*.md` files.

## ADR-1: The local API needs a per-launch token and a loopback bind

- **Context.** The Code Space API reads and writes files and runs commands. It was reachable from any host that could connect to the port (audit G1), with no authentication.
- **Decision.** The server binds to `127.0.0.1`. `proxy.ts` requires a per-launch token on every `/api/*` request, sent as an `HttpOnly; SameSite=Strict` cookie (issued on a same-origin page load) or as `Authorization: Bearer`. The token is random per launch and stored at `.codoptic-cache/api-token` (mode 0600). The Host and Origin checks stay in place.
- **Consequences.** Scripts (`scripts/agent-eval`) read the token file or `CODOPTIC_API_TOKEN`. A process that can read the file can call the API; there is no sandbox between the agent's own shell and that file (documented in `lib/security/apiToken.ts`).
- **Reverse if.** Codoptic is deployed multi-user behind real authentication, in which case the token is replaced by that identity.

## ADR-2: The operator, not the browser, sets the maximum autonomy

- **Context.** The client chose its own autonomy level, including `full_access_local`, which removes every approval gate (G2).
- **Decision.** `CODE_SPACE_MAX_AUTONOMY` is a server-side ceiling. The default is unrestricted, so existing behaviour is unchanged, and the UI still picks a level at or below it. A clamped request produces an `autonomy-clamped` status event.
- **Reverse if.** The product decides autonomy is purely a per-user preference.

## ADR-3: Ask and Plan modes are enforced by the executor

- **Context.** Read-only modes only filtered the tool list shown to the model; a hallucinated or injected `edit_file` still ran (G3).
- **Decision.** `blockedByMode` runs first in `ToolExecutor.execute`. Ask allows the Ask tool list; Plan allows read-only tools plus the two plan terminals.
- **Decision (an assistant-made design call in this revision, not an explicit user request; easy to reverse).** `exit_plan_mode` is no longer callable by the model. Planning ends when the user presses Build on the finished plan. Previously the model could release plan mode itself and implement with no approval.

## ADR-4: A run outlives its HTTP request

- **Context.** The agent route passed `req.signal` to the runtime, so a reload, network drop or laptop sleep cancelled the agent mid-edit and made client reconnection pointless (G6).
- **Decision.** The run takes its own signal. It ends on Stop (the cancel route), on completion, or at the wall-clock cap `CODE_SPACE_MAX_RUN_MS` (default 2 h). The client reattaches through `GET /api/code-space/runs/{id}/stream` using `Last-Event-ID`.
- **Consequences.** Closing the tab no longer stops a run. A Stop ends the run as `cancelled` with its partial edits snapshotted in a revert checkpoint rather than recorded as a failure. Reattachment replays structured events only; streamed prose and the final summary are not replayed.
- **Reverse if.** Runs must die with their tab (for example on a shared host).

## ADR-5: Project rules are in the first message; nested rules appear on first read

- **Context.** `AGENTS.md` / `CLAUDE.md` text reached the model only after the first compaction (C1), and `.cursor/rules` and nested rule files were ignored (C2).
- **Decision.** The constitution opens the first user message, once per thread. `.cursor/rules/*.md|mdc` load as project instructions. A folder's `AGENTS.md` / `CLAUDE.md` is attached to the result of the first `read_file` below that folder.

## ADR-6: Do not guess a model's context window

- **Context.** Unlisted models silently got 32k, and `gpt-4.1` matched `gpt-4` (8k) (C3). FreeRouter publishes no window metadata.
- **Decision.** Known families are matched most-specific first. Unknown models keep the conservative default unless `CODE_SPACE_CONTEXT_WINDOW` is set or the provider's own overflow error names its limit, which is then learned and reused. The compaction threshold is `min(100k, 70% of window − 4k)`.

## ADR-7: Decompose by mechanical extraction behind unchanged public APIs

- **Context.** `CodeSpaceWorkspace.tsx` (4,223 lines), `toolExecutor.ts` (2,160) and `agentRuntime.ts` (1,517) mixed unrelated concerns (G19).
- **Decision.** Split each by moving code into modules without changing behaviour, keeping the original exports as re-exports. `toolExecutor.ts` is now about 320 lines over `runtime/tools/*`; `agentRuntime.ts` is about 275 over `runtime/run/*`; `CodeSpaceWorkspace.tsx` is 739 over `components/code-space/workspace/*` and `lib/code-space/client/*`.
- **Verification.** Type check, lint and the full test suite pass before and after each split. The UI split was not exercised in a browser; see the open items below.

## ADR-8: Run lifetime follows the run, not the page

- **Context.** After ADR-4 a reload left the restored session on a stale "running" state, an unknown run id streamed forever, and a Stop clicked after completion rewrote the run as cancelled (L16).
- **Decision.** On load the UI reattaches once per in-flight session through `Last-Event-ID` and settles on the terminal event. `GET /runs/{id}/stream` answers 404 for a run with no events that is not live, and records `run.failed` for a run whose server died mid-run, so a replay always ends. `cancelRun` never changes a finished run, and the cancel route reports `aborted` truthfully. A steer for a run that is not live is a 404.
- **Agent shells.** PTY sessions an agent run opens are closed when that run ends (L15). A dev server started that way stops with the run; user-opened terminal-panel sessions are unaffected. Reverse this if agents should leave servers running for the user.
- **Verification.** Reload-mid-run was exercised in the built app in a browser: the session showed "Reconnected to the running task" and settled when the run finished.

## Open items (not decided or not verified)

- The UI was exercised for one flow only (open project, run, review patch, reload mid-run). Other panels have not been clicked through.
- A real process sandbox for the agent's shell remains opt-in and macOS-only (G17).
- Spend rates are operator-set via CODE_SPACE_INPUT_USD_PER_M and CODE_SPACE_OUTPUT_USD_PER_M (default: free for gateway providers, a conservative estimate for paid ones); there is no built-in per-model price table because prices cannot be verified here. Usage counts are the provider's own on every path (R6).
- No per-route rate limiting (A10). The API binds to loopback and needs the per-launch token, so the only caller is the user's own browser; concurrent runs are bounded by the per-workspace lock. Revisit if the app is ever served beyond loopback.
- Error bodies are not one envelope (A13): the proxy answers `{error:{code,message}}`, routes answer `{error:string}`. The client reads both; unifying them is a cosmetic change with no safety benefit.
- Reattach replays structured events only; streamed prose and the final summary are not restored after a reload.
- Prompt-injection hardening of the diagram prompts: the user's own description is not fenced in a delimited data block in `customPrompt.ts` and `fixPrompt.ts` (two `it.fails` tests record it). Changing it can alter diagram quality, so it waits for an eval comparison.
- Gemini `thoughtSignature` round-tripping (R15) is unverified against the installed SDK.
- Plan hash verification before a build (P11) is not done: it would only flag edits the user makes deliberately.
- Browser pages are vetted per request (redirects and subresources), but DNS names that resolve to link-local addresses are not (only literal hosts are checked).
- Prompt caching (R9/R14) marks the system prompt and tools only; the growing message history is not yet given a cache breakpoint.
- The production build prints 20 Turbopack 'dynamic filesystem access' warnings. Every one is a deliberate runtime read of a directory the user chose (project tree, repo map, validation, directory picker, key-pool state), which cannot be statically scoped. They only affect serverless bundle size; Codoptic runs as a local server. If it is ever deployed serverless, those routes need to move to a Node-only runtime or take `turbopackIgnore`.
- React-hooks lint warnings remain (23 set-state-in-effect, 13 exhaustive-deps): each is an effect-driven state reset in the UI that needs its own refactor and a UI check; none is a known defect.

## Closed since the first audit (verified by tests)

R9/R14 Anthropic cache_control and cached-token counting; R10 shim repair retry; R13 Gemini cut-off and malformed calls; P12 plan path; T10 large-file range reads; T11 background job pruning; git tool approval and error handling; browser URL policy and leaked browser; planning pipelines keep a finished diagram when only the guide fails; FreeRouter URL guard, image symlink write and web_search provider enum.
