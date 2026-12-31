import { describe, expect, it } from 'vitest';
import { stripAnsi } from '../terminalRunner';
import { leavesProcessBehind, sandboxDeniedNote } from '../tools/terminalTools';

// Q8 (31 Dec 2026). The terminal advice tells the truth: sudo is not a sandbox problem, `server & echo started` is caught like
// `server &`, and man's bold overstrikes are not sent to the model.

describe('terminal advice and output', () => {
  it('catches `server & echo started` as it catches `server &`', () => {
    expect(leavesProcessBehind('sleep 9137 & echo started')).toBe(true);
    expect(leavesProcessBehind('sleep 9137 &')).toBe(true);
    expect(leavesProcessBehind('sleep 1 && echo started')).toBe(false);
    expect(leavesProcessBehind('sleep 1 & echo started; kill $!')).toBe(false);
  });

  it('tells the truth about sudo: escalating the sandbox does not give it a password', () => {
    const note = sandboxDeniedNote('sudo true', true);
    expect(note).toContain('escalateSandbox does not supply one');
    expect(note).not.toContain('escalateSandbox:true');
    expect(sandboxDeniedNote('echo x > /private/x', true)).toContain('escalateSandbox:true');
    expect(sandboxDeniedNote('echo "sudo true" > note.txt', false)).toContain('escalateSandbox:true');
  });

  it('removes man and bold overstrikes from output', () => {
    expect(stripAnsi('N\bNA\bAM\bME\bE  list\n')).toBe('NAME  list\n');
    expect(stripAnsi('_\bX and \x1b[1mplain\x1b[0m\n')).toBe('X and plain\n');
    expect(stripAnsi('plain text\n')).toBe('plain text\n');
  });
});
