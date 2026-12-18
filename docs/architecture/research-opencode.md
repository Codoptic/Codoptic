# Research: OpenCode (anomalyco/opencode, V2 architecture; haiku sub-agent, web)

Verified from docs + specs/v2 (session.md, tools.md) + packages/core/src/permission.ts. V1 source paths 404'd, so edit "replacer" strategies, doom-loop thresholds, ripgrep use and tree-sitter command parsing are UNVERIFIED (not filled from memory).

- Inbox: prompts are durably queued; delivery `steer` (at the next safe step boundary) or `queue` (wait for idle). Each step reloads history and materialises tools; local tool calls start eagerly and may run concurrently.
- Retries: initial + at most 4 retries, jittered exponential backoff, for rate-limit, transport, incomplete-stream failures; generic retries do not consume the step allowance.
- Tool limits: read 2,000 lines / 50 KiB per page, images/PDF up to 20 MiB; glob and grep default 100 results, 30 s timeout; shell default 2 min, long output shortened with the full output saved to a file; webfetch up to 120 s; edit requires oldString to match exactly once unless replaceAll.
- Tools are typed: invalid input never executes; expected failures return a model-visible ToolFailure.
- Permissions: effects allow/ask/deny; rules {action, resource, effect}; last matching rule wins; any deny blocks, otherwise any ask prompts; default when unmatched = ask; shell patterns ending " *" also match the bare command; compound commands are split and each part checked; unanalysable commands fail if a shell deny applies; saved approvals never override deny; per-agent rules appended after global rules.
- Agents: build (default), plan (no edits to project files; shell still permission-controlled), general (subagent, cannot spawn), explore (read-only subagent); hidden compaction/title/summary agents; subagent nesting depth 1.
- Compaction: automatic; reserved buffer 15% of context (min 16k) so it fires near 85%; keeps ~15k tokens of recent conversation with long tool output shortened; structured summary (Objective / Next Move); one overflow-triggered compaction per run.
- Snapshots: separate internal git object store (no commits or index changes), files up to 2 MiB; /undo restores files and returns the prompt for editing.

Ranked adoption list (agent): exact-once edit contract; typed tools with model-visible failures; ordered allow/ask/deny with deny dominance; shell prefix patterns + compound splitting; bounded read/search output; git-object snapshots; structured rolling compaction; bounded jittered retries.
