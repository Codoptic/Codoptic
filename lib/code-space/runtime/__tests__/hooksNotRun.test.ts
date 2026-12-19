import { describe, expect, it } from 'vitest';
import { parseHooksFile, unrunHookEvents } from '../userHooks';

// Audit H-01 (the part still open): a hook the file declares for an event this version does not run must be reported,
// not silently ignored. PreToolUse, PostToolUse and Stop run; PreCompact does not.

describe('declared hooks that do not run are reported (H-01)', () => {
  it('names a PreCompact hook as not run, and leaves the events that run alone', () => {
    const parsed = parseHooksFile(JSON.stringify({
      hooks: {
        PreToolUse: [{ command: 'node guard.mjs' }],
        Stop: [{ command: 'node notify.mjs' }],
        PostToolUse: [{ command: 'node after.mjs' }],
        PreCompact: [{ command: 'node save.mjs' }],
      },
    }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual(['PreCompact']);
  });

  it('reports nothing when only PreToolUse is declared', () => {
    const parsed = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ command: 'node guard.mjs' }] } }));
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
  });
});
