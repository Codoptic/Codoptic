import { describe, expect, it } from 'vitest';
import { RecallTriggers } from '../memoryTriggers';

// Round six W2.5: memory is asked again when an error repeats, or the files move to another top folder. Once per error and per folder.

describe('RecallTriggers', () => {
  it('asks once, on the second time the same error comes back, and not again', () => {
    const triggers = new RecallTriggers();
    const call = { name: 'run_command', input: { command: 'npm test' } };
    expect(triggers.observe(call, 'EPERM: open lock file at 12:01', true)).toBeNull();
    expect(triggers.observe(call, 'EPERM: open lock file at 12:05', true)).toBe('EPERM: open lock file at 12:05');
    expect(triggers.observe(call, 'EPERM: open lock file at 12:09', true)).toBeNull();
  });

  it('does not ask for a different error, nor for a success', () => {
    const triggers = new RecallTriggers();
    const call = { name: 'run_command', input: { command: 'npm test' } };
    expect(triggers.observe(call, 'ENOENT: no such file', true)).toBeNull();
    expect(triggers.observe(call, 'EPERM: open lock file', true)).toBeNull();
    expect(triggers.observe(call, 'all 12 passed', false)).toBeNull();
  });

  it('asks when the files move to a new top folder, once for each folder', () => {
    const triggers = new RecallTriggers();
    expect(triggers.observe({ name: 'read_file', input: { path: 'src/parse.ts' } }, 'ok', false)).toBeNull();
    expect(triggers.observe({ name: 'read_file', input: { path: 'src/lex.ts' } }, 'ok', false)).toBeNull();
    expect(triggers.observe({ name: 'edit_file', input: { edits: [{ path: 'api/routes.ts', search: 'a', replace: 'b', reason: 'r' }] } }, 'applied', false)).toBe('api/routes.ts');
    // Back in src, a folder not asked about yet (it was where the work began): asked once.
    expect(triggers.observe({ name: 'read_file', input: { path: 'src/parse.ts' } }, 'ok', false)).toBe('src/parse.ts');
    expect(triggers.observe({ name: 'read_file', input: { path: 'api/auth.ts' } }, 'ok', false)).toBeNull();
    expect(triggers.observe({ name: 'read_file', input: { path: 'src/cli.ts' } }, 'ok', false)).toBeNull();
  });

  it('does nothing for a call that names no path', () => {
    expect(new RecallTriggers().observe({ name: 'search_text', input: { query: 'x' } }, 'found', false)).toBeNull();
  });
});
