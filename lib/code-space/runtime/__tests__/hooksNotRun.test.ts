import { describe, expect, it } from 'vitest';
import { parseHooksFile, unrunHookEvents } from '../userHooks';

// Audit H-01 (the part still open): a hook the file declares for an event this version does not run must be reported,
// not silently ignored. PreToolUse is the only event that runs.

describe('declared hooks that do not run are reported (H-01)', () => {
  it('names a Stop or PostToolUse hook as not run, and leaves PreToolUse alone', () => {
    const parsed = parseHooksFile(JSON.stringify({
      hooks: {
        PreToolUse: [{ command: 'node guard.mjs' }],
        Stop: [{ command: 'node notify.mjs' }],
        PostToolUse: [{ command: 'node after.mjs' }],
      },
    }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual(['PostToolUse', 'Stop']);
  });

  it('reports nothing when only PreToolUse is declared', () => {
    const parsed = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ command: 'node guard.mjs' }] } }));
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });
});
