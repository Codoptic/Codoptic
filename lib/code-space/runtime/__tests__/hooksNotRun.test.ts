import { describe, expect, it } from 'vitest';
import { parseHooksFile, unrunHookEvents } from '../userHooks';

// Audit H-01 (the part still open): a hook the file declares for an event this version does not run must be reported,
// not silently ignored. Every event the file accepts runs now (PreCompact, UserPromptSubmit and SessionStart joined the first three),
// so the report stays empty; it remains the place a future event that is parsed but not run would be named.

describe('declared hooks that do not run are reported (H-01)', () => {
  it('no longer names PreCompact as not run: every event the file accepts now runs', () => {
    const parsed = parseHooksFile(JSON.stringify({
      hooks: {
        PreToolUse: [{ command: 'node guard.mjs' }],
        Stop: [{ command: 'node notify.mjs' }],
        PostToolUse: [{ command: 'node after.mjs' }],
        PreCompact: [{ command: 'node save.mjs' }],
      },
    }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });

  it('reports nothing when only PreToolUse is declared', () => {
    const parsed = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ command: 'node guard.mjs' }] } }));
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });

  it('no longer names PostToolUseFailure as not run', () => {
    const parsed = parseHooksFile(JSON.stringify({ hooks: { PostToolUseFailure: [{ command: 'node after-fail.mjs' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });
});
