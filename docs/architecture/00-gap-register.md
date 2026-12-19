# Codoptic architecture revision: ranked gap register

Evidence: 8 code audits + 3 research reports in this folder (haiku sub-agents; findings marked V were re-verified by the lead by running them locally). Ranking = severity x blast radius x fix cost. IDs refer to the audit files.

## Tier 0: exploitable now (fix first)
| Gap | Evidence | Why it matters |
|---|---|---|
| G1 Unauthenticated HTTP API incl. file read/write across $HOME and arbitrary command exec (A1, A2, A8 V) | reproduced `sh -c` exec and home-dir read; server bound `*:3200` | Any LAN host or local process owns the machine; a web page cannot but any non-browser client can |
| G2 Client chooses autonomy; approval endpoint unauthenticated (A3, A4) | agent/route.ts body | `full_access_local` removes every gate |
| G3 Plan/ask mode not enforced in execute(); `exit_plan_mode` lets the model self-release (P1, P2 V) | toolExecutor.ts:669, 765 | Injected edit runs in "read-only" mode; plan approval is cosmetic |
| G4 Path guards: denylist not allow-list, lexical not realpath; symlink escapes in checkpoint restore, project file route (A5-A7, T6, T13) | pathGuard.ts | Writes outside the project |
| G5 Secrets reach the model: search_text, context graph, env scrubbing by name only (T1, T8, C4) | toolExecutor.ts:1956, contextGraphEngine.ts:395 | Credentials in prompts and logs |

## Tier 1: wrong results or lost work
| Gap | Evidence |
|---|---|
| G6 Cancel/abort semantics: stopReason never read; abort recorded as failure with partial edits and no checkpoint; disconnect cancels the run; no resume (L1-L3, U1-U4 V) |
| G7 Truncated stream or dropped connection runs a write tool with `{}` args (R3) |
| G8 Subagent/ask/plan runs have no spend cap; subagent ledger drops later edits (L4, L5, R1) |
| G9 Plan lifecycle: wrong prompt planned, answers consumed by later plans, paused thread in a 24h local file, unvalidated questions (P3-P6) |
| G10 Instruction files: AGENTS.md text not in the seed, nested/.cursor rules ignored (C1, C2); unlisted models get 32k windows, fixed 100k compaction (C3, C5) |
| G11 Key pool leak (inFlight never drops), 429 Retry-After ignored, SDK retries bypass rotation, Gemini no timeout/stop (R2, R4, R5, R11) |
| G12 integrationVerifier `missing_in_diff` can never fire (L12 V); todo_write is not "replace" (P7); memory proposals never persist (C6) |

## Tier 2: capability parity with top agents
| Gap | Reference |
|---|---|
| G13 Search parity: no glob tool, no type/multiline/head_limit/offset/-i control, no mtime sort, spawnSync ripgrep uncancellable, regex fallback can hang (T2, T3, T9) | Claude Code Grep/Glob contract |
| G14 read_file 4 MB cap, no pagination for large files/images/PDF (T10); long shell output not spilled to a file (T11) | OpenCode 2,000 lines/50 KiB; Cursor dynamic context discovery |
| G15 Policy: ordered allow/ask/deny, last-match-wins, shell prefix + compound splitting; terraform/kubectl/docker not gated (T5) | OpenCode permissions; Claude Code modes |
| G16 Parallel read-only tool calls; steer vs queue vs interrupt semantics; prompt-cache-stable prompts, usage-based spend, per-model prices (L7, L10, R6, R7, R14) | OpenCode steer/queue; DeepSeek KV cache |
| G17 Real sandbox is opt-in and macOS-only (T-note) | Claude Code seatbelt/bubblewrap |

## Tier 3: engineering hygiene
| Gap | Evidence |
|---|---|
| G18 CI partly in place (typecheck, lint, vitest, cycles); e2e and eval not run in CI, dead e2e config, 15 untested critical modules, vacuous eval assertions, no record/replay (Q1-Q7) |
| G19 God files: CodeSpaceWorkspace 809 lines now (was 4223; U10 line ranges are stale), toolExecutor 2160 (editFile 263 lines), agentRuntime 1517 (finishCode 384) (U10, L17); dead code: runAutomaticDelegation, buildTodos, 5 context modules (P9, P10, C10) |
| G20 UI: delta batching, fetch timeouts, a11y, statuses (U5-U14) |
