# Research: Claude Code, Anthropic engineering, Cursor (haiku sub-agent, web; vendor-stated figures)

Caveat from the agent: cursor.com/docs paths now redirect to docs.grok.com ("Cursor is now Grok Build"); Cursor figures are vendor-stated and the apply/shadow-workspace posts date from 2024. [unverified] = not confirmed in a fetched source.

## Claude Code
- Loop: gather context, act, verify, repeat. Modes: default, acceptEdits, plan, auto (classifier), dontAsk, bypassPermissions (containers only).
- Auto-mode classifier: prompting resumes after 3 consecutive or 20 total blocks; sees only user messages and tool calls; 0.4% false positives, 17% false negatives on overeager actions (self-reported).
- Sandbox: bubblewrap (Linux) / seatbelt (macOS), network via proxy outside sandbox; 84% fewer prompts (self-reported); docs say it is not a security boundary.
- Hooks: 35 events; exit 2 blocks on PreToolUse; command timeout 600s; additionalContext capped at 10,000 chars.
- Subagents: own context, summary return, tool allow/disallow lists, depth 3 default, >=20 concurrent.
- Memory: CLAUDE.md + auto memory; first 200 lines or 25KB of MEMORY.md load at start. Skills: description 1,536-char cap at startup, body on invocation; compaction re-attaches up to 5,000 tokens/skill, 25,000 total.
- Compaction reloads from disk: CLAUDE.md, auto memory, plan, up to five recent files. Checkpoints: per prompt, last 100, ~30 days; Bash-made and subagent edits not tracked.
- Headless: `claude -p` text/json/stream-json.

## Anthropic engineering
- Simplest workable design first; context is a finite attention budget; just-in-time retrieval; subagent summaries ~1,000-2,000 tokens.
- Multi-agent ~15x chat tokens; +90.2% over single agent on their research eval (self-reported); tokens explain ~80% of variance.
- Tools: default 25,000-token response cap; concise vs detailed response modes; errors should state the fix.

## Cursor
- Dynamic context discovery: long shell/MCP output written to files and read with tail; history kept for recovery after summarisation; MCP tool tokens -46.9% in A/B.
- Indexing: Merkle tree of file hashes, sync only differing entries, embeddings cached; semantic search +12.5% answer accuracy (vendor).
- Rules: Always / Apply to Specific Files / Apply Intelligently / Apply Manually; nested AGENTS.md; keep under 500 lines.
- Apply: full-file rewrite by a fine-tuned model with speculative edits (2024). Shadow workspace: hidden window applies edits for lint/type feedback (2024, opt-in, killed after 15 min idle).
- Parallel agents: per-agent git worktrees, setup script, cap 25 per machine, cleanup can delete uncommitted work.
- Hooks: exit 2 denies; other failures fail OPEN by default.

## Ranked principles (agent)
1 deterministic verification before done; 2 cap/paginate tool output and spill long output to files; 3 enforce policy in the harness, fail closed; 4 state outside context, reload after compaction; 5 scoped allowlists + OS sandbox + classifier escalation; 6 few high-impact tools with concise/detailed modes and actionable errors; 7 exploration subagents with narrow tools; 8 checkpoint and commit often (shell side effects escape checkpoints); 9 worktrees for parallel work; 10 progressive loading of rules/skills/MCP definitions.
