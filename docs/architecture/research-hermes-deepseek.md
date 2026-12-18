# Research: Hermes Agent and DeepSeek harness (haiku sub-agent, web; claims cite sources, several unverified)

## Hermes (Nous Research hermes-agent, MIT; Hermes-Function-Calling)
- Tool calls on the model side: `<tool_call>{"name","arguments"}</tool_call>`, results in `<tool_response>`; tools listed in `<tools>`. Runtime parsing of calls: unverified.
- Memory: agent-curated MEMORY.md + USER.md, FTS5 session search with LLM summarisation.
- Skills: written by the agent after complex tasks; a Curator maintains them (secondary source).
- Subagents (`delegate_task`): fresh context with goal+context only; no memory/clarify/send_message/cron for children; default 10 concurrent; max depth 1; only the final summary returns, capped at 24,000 chars.
- Compression: triggers at 0.50 of context length using API-reported counts; keeps first 3 messages and a token-budgeted tail; middle replaced by an LLM summary; tool outputs > 200 chars outside the tail are stubbed with no LLM call; safety net at 85%.
- Six terminal backends: local, Docker, SSH, Modal, Daytona, Vercel Sandbox.

## DeepSeek (api-docs.deepseek.com)
- Thinking mode + tools: `reasoning_content` must be passed back in ALL later requests when tools are present, else HTTP 400. Append the whole assistant message (content, reasoning_content, tool_calls).
- Tool calls: only the top-level `tools` array; results need matching `tool_call_id`.
- Strict mode (beta, /beta base_url): every property required, additionalProperties false, no min/max length/items.
- KV cache: on by default; needs an identical prefix; any early dynamic text (timestamps) or edited history is a miss; usage reports `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`.
- Unresolved: pricing figures (not fetched), FIM, an older page that reportedly says the opposite on reasoning_content.

## Adoption candidates (ranked by the agent; to be validated against our code)
1. Replay full assistant messages incl. reasoning_content with tools (contract test for the 400).
2. Prefix-stable prompts: static system+tools first, append-only history, stable tool order, no early timestamps; log cache hit tokens.
3. Stub old tool outputs before any LLM summary.
4. Compact near 50% of the model's real context window, protected head and tail, LLM summary of the middle.
5. Strict schemas where supported.
6. Subagents: fresh context, flat, capped summary return, restricted tools.
7. MEMORY.md/USER.md with single writer + FTS session search.
8. Prepare compaction ahead, swap in at the threshold.
