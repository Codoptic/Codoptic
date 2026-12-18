# Audit: memory, context, repo understanding (haiku sub-agent, read-only)

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| C1 | High | codeAgentLoop.ts:183,592,666-709; agentRuntime.ts:1302 | AGENTS.md/CLAUDE.md text enters the thread only after the first compaction; seed and system prompt list file names only; resume never sends it. | Put constitution text in the seed |
| C2 | High | instructionLoader.ts:19-21; repoMap.ts:99 | Only root-level instruction files load; nested AGENTS.md ignored; `.cursor/rules` (a directory) fails the isFile check. | Load rules from ancestors of touched paths |
| C3 | High | contextWindowManager.ts:19-48,68 | Unlisted models (claude-sonnet-4, claude-haiku-5-5, gpt-5) get the 32,000 default; 'gpt-4.1' matches 'gpt-4' (8,192). Evidence budget 10x4,000 chars instead of 24x16,000. | Exact-id capability registry, logged fallback |
| C4 | High | contextGraphEngine.ts:395-407 | Ranked files read without isSecretFilePath (only toolExecutor:789 checks); a traceback naming config/secrets.json puts it in the prompt. | Filter secret paths in listRepositoryFiles |
| C5 | Med | compactionEngine.ts:236-238; contextWindowManager.ts:13 | Compaction fires at a fixed 100,000 tokens for every model; chars/3.8 vs chars/4 estimators; memory tree (<=48,000 chars) not budgeted; a 32k model overflows first. | Threshold from the real window; use provider usage counts |
| C6 | Med | toolExecutor.ts:1106-1109; approve/route.ts:28 | propose_memory_update only appends to an in-memory array; nothing writes it; the agent reports a memory that never persists. | Write through the approval gate or tell the model it is not saved |
| C7 | Med | memoryManager.ts:116-128,143-163,189,198 | applyMemoryProposal overwrites whole files, no baseline hash or symlink check; memories carry no date; regex strips non-ASCII so non-English prompts match nothing. | Hash-check, updatedAt, Unicode classes |
| C8 | Med | codeAgentLoop.ts:172-177; compactionEngine.ts:145 | decisions/blockers never passed, summary always "none"; only 8 user messages kept despite comment (NOTE: my work-state summary in this session partly addresses user messages). | Pass ledger decisions; budgeted messages |
| C9 | Low | repoMap.ts:35-47; toolExecutor.ts:928 | "repo map" is an uncached flat glob rerun per seed/graph/repo_map call; counts only; lexical ranking, not PageRank. | Cache by root+mtime, build a symbol map once |
| C10 | Low | contextSummarizer.ts, contextEngine.ts:12, contextAssembler.ts:42, instructionLoader.ts:38, contextWindowManager.ts:61 | No live callers (grep-verified); skills.ts:10 promises .agent/skills loading nothing implements. | Delete or wire |
| C11 | Low | instructionLoader.ts:44; contextAssembler.ts:61 | Missing "KEY: value" redaction memoryManager has; constitution truncated at 8,000 chars with no marker. | One redactor; truncation marker |
| C12 | Low | mention-index/route.ts:82; pathGuard.ts | ?rootPath= lists filenames anywhere outside system folders. | Registered projects only |

Mention path traversal checked and safe (query.ts:39-47, contextGraphEngine.ts:309-313).
