// @vitest-environment node
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APPROVAL_CHARS, approvalView, toolCallTitle, toolDiffs, toolLocations } from '../server/display';

const plain = (value: string) => value;

describe('the titles of a tool call in progress', () => {
  it('names the command, the file, the search and the file list', () => {
    expect(toolCallTitle('run_command', { command: 'npm', args: ['test'] })).toBe('npm test');
    expect(toolCallTitle('read_file', { path: 'src/a.ts' })).toBe('src/a.ts');
    expect(toolCallTitle('edit_file', { edits: [{ path: 'src/a.ts', search: 'a', replace: 'b' }] })).toBe('src/a.ts');
    expect(toolCallTitle('search_text', { query: 'foo' })).toBe('search: foo');
    expect(toolCallTitle('glob', { pattern: '**/*.ts' })).toBe('find: **/*.ts');
  });

  it('gives the file paths as absolute locations, so the editor can open them', () => {
    expect(toolLocations('read_file', { path: 'src/a.ts' }, '/work/app')).toEqual([{ path: path.resolve('/work/app', 'src/a.ts') }]);
    expect(toolLocations('run_command', { command: 'npm' }, '/work/app')).toEqual([]);
  });

  it('shows an edit as a diff of what it replaces, and a new file as added text', () => {
    const edit = toolDiffs('edit_file', { edits: [{ path: 'src/a.ts', search: 'const a = 1;', replace: 'const a = 2;' }] }, '/work/app', plain);
    expect(edit).toEqual([{ type: 'diff', path: path.resolve('/work/app', 'src/a.ts'), oldText: 'const a = 1;', newText: 'const a = 2;' }]);
    const created = toolDiffs('create_files', { files: [{ path: 'new.ts', content: 'x' }] }, '/work/app', plain);
    expect(created[0]).toMatchObject({ type: 'diff', oldText: null, newText: 'x' });
  });
});

describe('the approval text', () => {
  it('shows the command, and the folder only when it is not the project', () => {
    const same = approvalView({ tool: 'run_command', input: { command: 'npm', args: ['test'] }, cwd: '/work/app', projectRoot: '/work/app', redact: plain });
    expect(same.title).toBe('Run command: npm test');
    expect(same.text).toContain('npm test');
    expect(same.text).not.toContain('In folder');
    const elsewhere = approvalView({ tool: 'run_command', input: { command: 'npm', args: ['test'] }, cwd: '/work/other', projectRoot: '/work/app', redact: plain });
    expect(elsewhere.text).toContain('In folder: /work/other');
  });

  it('cuts a long approval at the limit and says so, so only Allow once and Reject can be offered', () => {
    const view = approvalView({ tool: 'run_command', input: { command: 'echo', args: ['x'.repeat(APPROVAL_CHARS + 500)] }, cwd: '/work/app', projectRoot: '/work/app', redact: plain });
    expect(view.cut).toBe(true);
    expect(view.text).toContain('Only "Allow once" and "Reject" are offered here.');
    expect(view.text.length).toBeLessThan(APPROVAL_CHARS + 300);
  });

  it('redacts what it shows', () => {
    const view = approvalView({ tool: 'run_command', input: { command: 'curl', args: ['-H', 'token SECRET-VALUE'] }, cwd: '/work/app', projectRoot: '/work/app', redact: (value) => value.replaceAll('SECRET-VALUE', '[REDACTED]') });
    expect(view.text).not.toContain('SECRET-VALUE');
  });
});
