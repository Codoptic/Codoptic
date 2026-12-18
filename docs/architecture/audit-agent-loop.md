# Audit: agent loop and runtime (haiku sub-agent, read-only; V = re-verified by the lead)

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| L1 V | High | agentRuntime.ts:811,1069,1198 | `stopReason` is never read (zero matches). Stop, spend_exhausted, turns_exhausted fall through to validation + supervisor, then run.completed/agent_done; a cancelled run can be recorded needs_review or verified. | Branch on stopReason, return early with cancelled status |
| L2 | High | codeAgentLoop.ts:206-222,454; toolExecutor.ts:777; agentRuntime.ts:247-253 | AbortError from a model stream or mutating tool is rethrown and recorded run.failed; partial edits stay on disk with no revert checkpoint (created at 1116) and no verdict. | Catch abort in loop, return stopReason 'aborted' |
| L3 | High | agent/route.ts (req.signal), agentRuntime.ts:156 | Client disconnect cancels the run; nothing can reattach. Runtime behaviour unverified. | Run lifetime = explicit cancel, not the request |
| L4 | High | subagentRunner.ts:196 | Child ledger merged only for paths the parent lacks; a child's later edit to an already-tracked file is dropped, so supervisor/checkpoint see stale content. | Overwrite afterContent, keep first beforeContent |
| L5 | High | subagentRunner.ts:188; agentRuntime.ts:417-441,504-512 | Only code-mode parent has a SpendMeter; subagents, ask and plan runs have no USD/token cap, only a turn cap (up to 160). | Pass parent meter to every loop |
| L6 | Med | codeAgentLoop.ts:451-452,188-190 | Mutation budget exhaustion never ends the loop; model keeps issuing rejected edits (~120 calls). | End loop when exhausted |
| L7 | Med | codeAgentLoop.ts:336-504 | Tool calls run strictly sequentially, including read-only. | Promise.all for consecutive read-only calls, results in order |
| L8 | Med | codeAgentLoop.ts:246-251; subagentRunner.ts:189 | success=true whenever end_turn, even with empty text. | Require non-empty summary |
| L9 | Med | codeAgentLoop.ts:206-229 | Spend recorded only after a successful turn; failed/aborted calls lose billed tokens. Only retry is for prompt-size errors; no backoff for 429/5xx. | Record in finally; bounded retry |
| L10 | Med | steerQueue.ts:10,25; steer/route.ts:17-18; codeAgentLoop.ts:156 | queue/steer/interrupt behave identically, drain only at loop top; interrupt aborts the run so its text is never delivered; entries for unknown runIds never removed. | Validate runId; clear on run end; real semantics |
| L11 | Med | repairLoop.ts:76 | continueWith result ignored; after abort/spend exhaustion it still validates. | Check stopReason |
| L12 V | Med | integrationVerifier.ts:45 | `pathDiff.includes(path)` is always true for non-empty `git diff -- path`; missing_in_diff never fires. git calls also run twice. | One parsed `git diff --name-only` |
| L13 | Low | agentRuntime.ts:1090,1146 | Critic subagent result never reaches the supervisor (cost without a gate). | Remove or gate |
| L14 | Low | codeAgentLoop.ts:469-471 | Stuck-repeat completes with stopReason 'completed', success=false. | Dedicated stopReason |
| L15 | Low | agentRuntime.ts:254-258; ptySessionManager.ts:18 | PTY sessions not disposed at run end; dev servers survive Stop until 30-min idle sweep. | Dispose in finally |
| L16 | Low | runs/[runId]/cancel/route.ts:8-12 | /agent runs: cancelRun throws "Run not found" -> 404 though abort succeeded. | Treat as success |
| L17 | Size | agentRuntime.ts 1517 lines | finishCode ~384, executeToolCalls ~192, finishPlan ~190, runValidationPhase ~180, run ~114; planAgentLoop.ts (191 lines) has no loop. | Split by phase |

Unverified: provider-level timeouts, pendingToolApproval/backgroundJobs map growth.
