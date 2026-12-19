# Verification wording and no-test runs (audit GM-2)

Status: design note for GM-2. The findings below were gathered by a research session and relayed through the peer session. They were **not re-checked against the sources in this session**; a reviewer should confirm each one before relying on it.

## Decision

- "verified" only when a real check ran and passed: a test, build, typecheck, lint or script, from the validation runs or from a `run_command` the agent ran itself.
- A changed run with no such check is `needs_review`, with the reason shown: "No test or build command was detected" or "Only a syntax check ran".
- Discovery looks harder before giving up: package scripts, Makefile, Gradle or Maven, tox, then exact allow-listed commands in fenced blocks of AGENTS.md or CLAUDE.md.
- A syntax check of changed files is a labelled fallback. It is never called a test.
- One nudge: when files changed, nothing failed and no check passed, the model is sent back once to run a targeted check or repro.
- The final message names what was checked and what was not.

## Relayed research (not re-verified here)

- No product labels a changed-but-unchecked run "verified" or "success".
- OpenCode: no auto-detected test or build commands and no post-edit verification (TODOs in its edit and write tools).
- Aider: runs tests only when configured (`--test-cmd`, `--auto-test`); up to three reflections on failure; a tree-sitter syntax check when no linter is set.
- SWE-agent: the submit step runs no tests.
- Codex guidance: state explicitly any residual risks or testing gaps.
- Claude Code: Stop and PostToolUse hooks can force a verification step (exit code 2).
- Not confirmed: Cursor Agent Review, Cline, Roo Code, OpenHands, Goose, Continue.

Inference from the above: the common convention is to say plainly what was not verified. No product in the list labels such a run "needs review"; that label is this project's own choice.
