import { describe, expect, it } from 'vitest';
import { RefusedWork } from '../refusedWork';

// QA pass 3 QA-06: under Confirm mode the shell was blocked ("1 failed" on the card), yet the final answer said "Ran the requested shell
// command ... and replied DONE". Whatever the model writes, the person is told what did not run.

const blocked = { isError: true, content: 'run_command is blocked under suggest_only (Confirm mode): shell commands are not available. Do not retry this tool in this run.' };

describe('work the run was refused', () => {
  it('says what did not run when a command was blocked and the summary claims otherwise', () => {
    const refused = new RefusedWork();
    refused.note({ name: 'run_command', input: { command: 'for i in 1 2 3; do sleep 1; done' } }, blocked);
    const note = refused.footnote('Ran the requested shell command and replied DONE as instructed.');
    expect(note).toMatch(/did not run/i);
    expect(note).toContain('for i in 1 2 3; do sleep 1; done');
    expect(note).toMatch(/Confirm mode|blocked/i);
  });

  it('covers a call the person rejected and one nobody answered in time', () => {
    const refused = new RefusedWork();
    refused.note({ name: 'run_command', input: { command: 'rm -rf build' } }, { isError: true, content: 'User rejected run_command.' });
    refused.note({ name: 'edit_file', input: { edits: [{ path: 'a.ts' }] } }, { isError: true, content: 'edit_file was not approved in time, so it did not run. Continue without it or ask the user.' });
    const note = refused.footnote('All done.');
    expect(note).toContain('rm -rf build');
    expect(note).toMatch(/rejected/i);
    expect(note).toContain('edit_file');
    expect(note).toMatch(/not approved in time|nobody answered/i);
  });

  it('forgets a refusal once the same call later ran', () => {
    const refused = new RefusedWork();
    const call = { name: 'run_command', input: { command: 'npm test' } };
    refused.note(call, { isError: true, content: 'User rejected run_command.' });
    refused.note(call, { isError: false, content: 'Exit code 0' });
    expect(refused.footnote('Tests pass.')).toBe('');
  });

  it('stays quiet when the summary already says it did not run', () => {
    const refused = new RefusedWork();
    refused.note({ name: 'run_command', input: { command: 'npm test' } }, blocked);
    expect(refused.footnote('I could not run `npm test`: shell commands are blocked in Confirm mode.')).toBe('');
  });

  it('ignores ordinary failures, which are the model\'s to report', () => {
    const refused = new RefusedWork();
    refused.note({ name: 'run_command', input: { command: 'npm test' } }, { isError: true, content: 'Exit code 1\nFAIL a.test.ts' });
    refused.note({ name: 'read_file', input: { path: 'x' } }, { isError: true, content: 'File not found' });
    expect(refused.footnote('Tests fail.')).toBe('');
  });

  it('lists at most four, and says how many more', () => {
    const refused = new RefusedWork();
    for (let i = 0; i < 6; i += 1) refused.note({ name: 'run_command', input: { command: `cmd-${i}` } }, blocked);
    const note = refused.footnote('Done.');
    expect(note).toContain('cmd-0');
    expect(note).not.toContain('cmd-5');
    expect(note).toMatch(/2 more/);
  });

  it('cuts a long command', () => {
    const refused = new RefusedWork();
    refused.note({ name: 'run_command', input: { command: 'x'.repeat(500) } }, blocked);
    expect(refused.footnote('Done.').length).toBeLessThan(400);
  });
});

