# Audit: tests, CI, evals (haiku sub-agent, read-only; items marked V were re-verified by the lead)

| # | Sev | Finding | Fix |
|---|---|---|---|
| Q1 | Critical | Partly fixed: .github/workflows/ci.yml runs typecheck, lint, vitest and the cycle check on push and pull_request. Still not run on a change: e2e and eval, and no git hooks. | Add e2e and eval to CI; add pre-commit hook |
| Q2 | High | playwright.config.ts testDir ./tests/e2e does not exist; scripts test:e2e/test:visual dead. | One smoke spec or remove |
| Q3 | High | 15 modules with no test importing them (basename grep, transitive coverage unverified): userHooks, runManager, sessionManager, worktreeManager, rewindStore, patchStore, planAgentLoop, runState, instructionLoader, browserController, providers anthropic/openaiCompat/openrouter/toolShim, displaySanitizer. | Contract tests, start with userHooks, worktreeManager |
| Q4 | Med | Tests that cannot fail: monacoDefaults.test.tsx:42-57, layout strategies.test.ts:57-63 (asserts the mock's own return), FileMentionInput.test.tsx:180. | Assert real output |
| Q5 | High | Eval harness: vacuous passes (failFastValidation, diffGateBeforeValidation, noVerifiedWithoutChanges), overpromising scenario names (approval-resume, crash-wake check one event), needs live server + live model, no record/replay, fixtures shared by scenario name under ~/Downloads so concurrent runs collide. | Record SSE transcripts, replay in vitest; scheduled live run |
| Q6 | Med | No property/fuzz tests (editBlocks ~20 examples, commandLine 6); no concurrency tests for runManager/sessionManager/abort registry; SSE disconnect only at safeSseWriter level. | fast-check for editBlocks, commandLine |
| Q7 | Med | Flaky: wall-clock <300ms assertion (mentions/query.test.ts:238); ~20 files mkdtemp under process.cwd(); only two stores redirected in vitest.setup.ts. | os.tmpdir() + cleanup; relative bound |
