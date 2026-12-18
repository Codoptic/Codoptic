# Audit: providers and resilience (haiku sub-agent, read-only)

Correction from the agent: openai/anthropic/local SDK calls DO have defaults (600 s timeout, 2 retries). Real timeout gaps are Gemini and the validate() calls. (This supersedes the earlier scan claim of 16 unprotected calls.)

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| R1 | High | subagentRunner.ts:188 | Subagent loop gets no `spend`; repeated subagents bypass CODE_SPACE_MAX_RUN_USD. (Same as L5.) | Pass parent meter |
| R2 | High | retry.ts:125,149-152 | With cooldownKey, 429 waits clamp to 8 s ignoring Retry-After up to 60 s; 8 attempts land inside one 60 s window. | Honour Retry-After up to the cap |
| R3 | High | openaiCompatibleProvider.ts:306-312; openai.ts:166-176 | Clean EOF without finish_reason/[DONE] is not an error; unparsed tool args become {} (line 309) and the tool RUNS. A dropped connection executes a write tool with empty input. | Retryable error; never run unparsed args |
| R4 | High | keyPool.ts:177-185,246-248,385 | reconcile() replaces slot objects so in-flight releases decrement stale objects; inFlight never drops; a key stays at cap and runs fail after 120 s. | Reconcile in place by key |
| R5 | High | gemini.ts:26,55,81 | No timeout/signal on chat(); ignores Stop; stream has signal but no timeout; SDK sets none. | signal + AbortSignal.timeout at all sites |
| R6 | Med | openai.ts:139-177; gemini.ts:98; codeAgentLoop.ts:229 | Usage never captured (no include_usage; usageMetadata ignored); spend estimated from characters, omits tool args and reasoning tokens. | Request usage; map usageMetadata |
| R7 | Med | spendMeter.ts:18-19,106-117 | One $3/$15 rate for every paid model; cache tokens unpriced. | Per-model rates |
| R8 | Med | agentRuntime.ts:252-253; eventStore.ts:10 | Raw provider error text reaches the browser; redaction covers only sk-, ghp_, xox. | Redact exact pool key values and nvapi-/AIza/gsk_ |
| R9 | Med | local.ts:80-82 | Any tools-request error (incl. timeout) reruns via the shim: a stalled local model waited on twice. | Fall back only on unsupported-parameter errors |
| R10 | Med | toolShim.ts:75-77 | Unparseable output becomes end_turn with raw text; toolChoice 'required' never enforced. | Invalid-output error |
| R11 | Med | openai.ts:20; anthropic.ts:21; local.ts:25 | SDK retries timeouts, so one call can take 30 min outside withRetry and key rotation. | maxRetries 0 + explicit timeout |
| R12 | Med | contextWindowManager.ts:19-48 | (= C3) substring registry; no output/tool/reasoning data. | Exact-id registry |
| R13 | Med | gemini.ts:96,102-112 | MAX_TOKENS with calls runs as tool_use skipping truncation guard; MALFORMED_FUNCTION_CALL silently ends the turn. | Apply guard; surface malformed |
| R14 | Low | anthropic.ts:108 vs 148 | Non-stream promptTokens omits cache tokens; no cache_control anywhere, so no prompt caching. | cache_control on system prompt |
| R15 | ? | gemini.ts:83-88,136 | functionCall thoughtSignature dropped (unverified). | Verify, then round-trip |
