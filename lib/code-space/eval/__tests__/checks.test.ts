// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { runChecks } from '../checks';

const answer = 'Found the missing CSRF token on line 12.';

describe('code checks run before any judge', () => {
  it('passes when every check holds', () => {
    const result = runChecks([{ kind: 'contains', text: 'CSRF' }, { kind: 'pattern', pattern: 'line \\d+' }], { answer, toolsUsed: [], dir: '' });
    expect(result).toEqual({ passed: true, failed: [] });
  });

  it('names the check that failed', () => {
    const result = runChecks([{ kind: 'contains', text: 'XSS' }], { answer, toolsUsed: [], dir: '' });
    expect(result.passed).toBe(false);
    expect(result.failed).toEqual(['contains "XSS"']);
  });

  it('checks a tool the run used', () => {
    expect(runChecks([{ kind: 'toolUsed', tool: 'read_file' }], { answer, toolsUsed: ['read_file'], dir: '' }).passed).toBe(true);
    expect(runChecks([{ kind: 'toolUsed', tool: 'write_file' }], { answer, toolsUsed: ['read_file'], dir: '' }).passed).toBe(false);
  });

  it('refuses a file check that leaves the copy', () => {
    const result = runChecks([{ kind: 'fileExists', path: '../../outside.txt' }], { answer, toolsUsed: [], dir: '/tmp/copy-does-not-exist' });
    expect(result.passed).toBe(false);
  });

  it('a pattern that does not compile fails the check instead of throwing', () => {
    const result = runChecks([{ kind: 'pattern', pattern: '(' }], { answer, toolsUsed: [], dir: '' });
    expect(result.passed).toBe(false);
  });
});
