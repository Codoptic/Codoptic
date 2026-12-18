# Audit: planning, questions, todos, orchestration (haiku sub-agent, read-only; V = re-verified)

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| P1 V | High | toolExecutor.ts:669-671; codeAgentLoop.ts:515; agentRuntime.ts:510 | Plan mode is only a tool-LIST filter. `execute()` never checks `ctx.permissionMode` (only written at toolExecutor:766). A hallucinated or injected edit_file/run_command executes during plan. | Reject non-read-only tools in execute() when mode is plan or ask |
| P2 V | High | toolExecutor.ts:765-766; planAgentLoop.ts:77; agentRuntime.ts:565-575 | `exit_plan_mode` is in the plan tool list; the model can release plan mode itself, then implement with code tools in the same run with no user approval. | Remove from plan tools, or make it a pause needing approval |
| P3 | High | agentRuntime.ts:1451-1452 (used :159) | findOriginalPlanPrompt returns the first non-answer user message in the whole session: later "plan billing export" is planned as the first request. | Use the latest non-answer user message |
| P4 | High | agentRuntime.ts:474-478, :517 | Answers are searched across all history, so any later plan is treated as already clarified and consumes the paused thread. | Honour answers only when latest |
| P5 | Med | planThreadStore.ts:41-52 | Paused plan thread is a local file keyed by sessionId, deleted before the prompt check, dropped after 24h or >4 MB. Late answers re-explore and ask different questions. | Persist in the run record; fail visibly |
| P6 | Med | toolExecutor.ts:1771-1774, parseClarifyingQuestion:485; PlanClarificationPanel.tsx:86 | No validation: slice(0,6) vs prompt "1-3", no 2-4 option cap, no header, no duplicate check, invalid questions dropped silently, UI keys on label, no "Other" free text. | Schema-validate 1-4 questions, 2-4 unique options, header <=12 chars, add Other, return errors to model |
| P7 | Med | toolExecutor.ts:384-395; todoBoard.ts:13-22; Workspace:2390 | todo_write described as "replace" but upserts; no in_progress status; UI ignores todo_created for existing ids. | Replace semantics, status enum, upsert in UI |
| P8 | Med | todoBoard.ts (in-memory Map); codeAgentLoop.ts:185 | Board is per-run memory, re-injected only in the compaction branch; lost on restart. | Persist per session; inject every turn |
| P9 | Med | planningEngine.ts:167-169 | buildTodos always returns []; its consumers are no-ops. | Delete dead source |
| P10 | Med | agentRuntime.ts:299,142 | runAutomaticDelegation has no caller; DelegationPlanner/AgentOrchestrator.reconcile reachable only through it; RunManager no in-repo UI caller; coworking live, writes files per transition. | Delete delegation branch |
| P11 | Low | agentRuntime.ts:729; toolExecutor.ts:157 | planSnapshotHash computed, never compared. | Verify at build or drop |
| P12 | Low | planBuild.ts extractBuildPlanPath; agentRuntime.ts:1455 | Regex permits ../ with no containment check (unverified downstream). | Resolve and require under .agent/plans |

Not a defect: lib/agent/planning/{planner,multilayer,customMultilayer}.ts are live for the separate App Planner (/plan) diagram product.
Unverified: whether the composer blocks new prompts while questions are pending.
