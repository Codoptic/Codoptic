import { describe, expect, it } from 'vitest';
import { calledAsCommand } from '../tools/terminalTools';

const isTool = (name: string) => ['monitor', 'tell_person'].includes(name);

describe('a tool looked for in the shell', () => {
  it('is named as a tool, whichever shell says it is missing', () => {
    for (const output of ['/bin/bash: monitor: command not found', '/bin/sh: 1: monitor: not found', 'bash: line 1: monitor: command not found']) {
      expect(calledAsCommand(output, isTool)).toContain('monitor: a tool of yours');
    }
  });

  it('says nothing about any other missing command, or a tool only mentioned', () => {
    expect(calledAsCommand('/bin/bash: pnpm: command not found', isTool)).toBe('');
    expect(calledAsCommand('the monitor is on', isTool)).toBe('');
  });
});
