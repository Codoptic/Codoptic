import { describe, expect, it } from 'vitest';
import { reduceToolApprovals } from '../toolApprovals';

describe('reduceToolApprovals', () => {
  it('adds a parked call with a readable target and removes it on decision', () => {
    let state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r1',
      payload: { toolCallId: 'c1', tool: 'run_command', reason: 'High risk', input: { command: 'npm', args: ['install', 'left-pad'] } },
    });
    expect(state).toHaveLength(1);
    expect(state[0]?.target).toBe('npm install left-pad');
    state = reduceToolApprovals(state, { type: 'tool.approval.required', runId: 'r1', payload: { toolCallId: 'c1', tool: 'run_command' } });
    expect(state).toHaveLength(1);
    expect(reduceToolApprovals(state, { type: 'tool.approved', payload: { toolCallId: 'c1' } })).toEqual([]);
  });

  it('ignores propose-only notices and clears a finished run', () => {
    expect(reduceToolApprovals([], { type: 'tool.approval.required', payload: { tool: 'edit_file' } })).toEqual([]);
    const state = reduceToolApprovals([], { type: 'tool.approval.required', runId: 'r2', payload: { toolCallId: 'c2', tool: 'edit_file', input: { edits: [{ path: 'a.ts' }, { path: 'a.ts' }] } } });
    expect(state[0]?.target).toBe('a.ts');
    expect(reduceToolApprovals(state, { type: 'run.completed', runId: 'r2' })).toEqual([]);
  });

  it('keeps the full command, never cutting it at 400 characters (audit API-H2)', () => {
    const long = `echo ${'a'.repeat(1200)} END`;
    const state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r3',
      payload: { toolCallId: 'c3', tool: 'run_command', input: { command: long } },
    });
    expect(state[0]?.target).toBe(long);
    expect(state[0]?.target.endsWith(' END')).toBe(true);
  });

  it('escapes bidi overrides and zero-width characters, and counts them', () => {
    const trick = 'rm -rf build\u202E\u200B safe.txt';
    const state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r4',
      payload: { toolCallId: 'c4', tool: 'run_command', cwd: '/work\u2066x', input: { command: trick } },
    });
    expect(state[0]?.target).toBe('rm -rf build\\u202E\\u200B safe.txt');
    expect(state[0]?.hiddenCharacters).toBe(3);
    expect(state[0]?.cwd).toBe('/work\\u2066x');
    expect(state[0]?.target).not.toMatch(/[\u202A-\u202E\u200B-\u200F]/);
  });

  it('escapes carriage returns but keeps tabs and newlines', () => {
    const state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r5',
      payload: { toolCallId: 'c5', tool: 'run_command', input: { command: 'echo a\rb\tc\nd' } },
    });
    expect(state[0]?.target).toBe('echo a\\u000Db\tc\nd');
    expect(state[0]?.hiddenCharacters).toBe(1);
  });

  it('shows every edit in full, with its search and replace text', () => {
    const state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r6',
      payload: {
        toolCallId: 'c6',
        tool: 'edit_file',
        input: { edits: [{ path: 'a.ts', search: 'const x = 1', replace: 'const x = 2' }, { path: 'b.ts', search: 'y', replace: 'z' }] },
      },
    });
    expect(state[0]?.target).toBe('a.ts, b.ts');
    expect(state[0]?.details.map((detail) => detail.label)).toEqual(['edit 1 of 2: a.ts', 'edit 2 of 2: b.ts']);
    expect(state[0]?.details[0]?.text).toBe('search:\nconst x = 1\n\nreplace:\nconst x = 2');
  });

  it('shows the whole input as JSON for a tool it does not know, so no argument is hidden', () => {
    const state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r7',
      payload: { toolCallId: 'c7', tool: 'mystery', input: { hidden: 'value', other: 2 } },
    });
    expect(state[0]?.details[0]?.label).toBe('input');
    expect(state[0]?.details[0]?.text).toContain('"hidden": "value"');
  });
});
