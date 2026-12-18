# Audit: tool layer, search, terminal, patch apply (haiku sub-agent, read-only)

| # | Sev | Where | Finding | Fix |
|---|---|---|---|---|
| T1 | High | toolExecutor.ts:1956-1958; repoMap.ts:89 | search_text excludes .env/*.pem/*.key but not secrets.*, credentials.json; output unredacted into the prompt (read_file would refuse them). | isSecretFilePath on candidates; redact |
| T2 | High | toolExecutor.ts:1959 | ripgrep via spawnSync, no abort signal; blocks the server up to 30 s. | async spawn tied to ctx.signal |
| T3 | High | toolExecutor.ts:886-892 | Fallback regex deadline checked only between files; catastrophic pattern blocks the event loop. | RE2 / per-line budget |
| T4 | High | toolExecutor.ts:1990, 1930-1936; terminalRunner approval skip | decide() returns auto for unregistered tools; create_pull_request's git push skipped (no allowRisky), reported as success, then `gh pr create` runs on an unpushed branch. | Fail closed on unknown tools; skipped = error |
| T5 | High | terminalPolicy.ts:21-44 | Gating misses terraform, kubectl, docker, psql, gh api, find -delete, ln; run_command is "medium" and runs unprompted under auto_safe_tools/sandbox_autonomy. | Allow-list safe programs |
| T6 | High | checkpointManager.ts:146-164 | restoreFileCheckpoint writes after lexical checks only (skips assertWritableTarget); symlink -> overwrite files outside root. | realpath every target |
| T7 | Med | terminalRunner.ts ~97 | stdin never closed; prompting CLIs hang until the 120 s timeout. | stdio ['ignore','pipe','pipe'] |
| T8 | Med | lib/security/secrets.ts:11 | Env scrubbing by variable NAME only; URL-embedded creds and vendor key prefixes reach child env. | Also scrub values |
| T9 | Med | toolExecutor.ts:837,886,1954 | No glob tool, type filter, multiline, head_limit, offset, case option (-i forced), mtime sort; list_files silently caps at 500, fallback at 80 matches, fallback ignores .gitignore; no replace_all in editBlocks.ts:331. | Add, with truncation notices |
| T10 | Med | repoMap.ts:24,100 | read_file cannot read any file >4 MB at any offset; no image/PDF/notebook. | Line-range streaming |
| T11 | Med | toolExecutor.ts:1516-1528 | Background jobs inherit 120 s timeout; no poll/stop tools. | Longer timeout + job tools |
| T12 | Med | checkpointManager.ts:25-27,81-84 | Pre-edit file contents to os.tmpdir(), no pruning, no file mode. | Project store, 0600, retention cap |
| T13 | Low | toolExecutor.ts ~822, ~1442; terminalRunner resolveCommandCwd | Lexical containment only (list_files names outside root, mkdir follows links, cwd can be a link). | resolveWorkspacePath everywhere |
| T14 | Low | toolRegistry.ts:128,290,308; autonomyPolicy.ts:61 | apply_patch, propose_patch, risk_assessment registered but unreachable; propose_edit_blocks referenced, never defined; run_command background/notifyOnOutput read but missing from spec. | One registry source |
| T15 | Low | patchApply.ts:122-189,235 | Rollback writes an empty file when existedBefore unset; no lock across conflict check and write (unverified). | Require existedBefore; hold workspaceLock |

Size: editFile is 263 lines (toolExecutor.ts:1112-1374).
Sandbox: sandboxRuntime.ts:20-27 is opt-in and a no-op off macOS; commands run with full user rights by default.
