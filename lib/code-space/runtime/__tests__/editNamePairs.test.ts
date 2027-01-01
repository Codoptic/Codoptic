import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { readEdits, withEditNames } from '../tools/editShapes';

// The schema says old_string and new_string; the tool has always read search and replace. Both pairs must do the same edit.
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-edit-names-'));
  await writeFile(path.join(root, 'a.ts'), 'const a = 1;\nconst b = 2;\n', 'utf8');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function contextFor(): CodeAgentContext {
  return {
    root, runId: 'run-names', projectId: 'p', sessionId: 's-names', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
    editFailures: new Map(), readFiles: new Set(['a.ts']), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

const edit = (input: Record<string, unknown>): ToolCall => ({ id: 'e', name: 'edit_file', input });

describe('edit_file accepts either pair of names', () => {
  it('applies an edits array written with old_string and new_string', async () => {
    const result = await new ToolExecutor().execute(edit({ edits: [{ path: 'a.ts', old_string: 'const a = 1;', new_string: 'const a = 10;', reason: 'x' }] }), contextFor());
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('const a = 10;\nconst b = 2;\n');
  });

  it('applies an edits array written with search and replace', async () => {
    const result = await new ToolExecutor().execute(edit({ edits: [{ path: 'a.ts', search: 'const b = 2;', replace: 'const b = 20;', reason: 'x' }] }), contextFor());
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('const a = 1;\nconst b = 20;\n');
  });

  it('applies a flat call written with old_string and new_string, as the schema shows it', async () => {
    const result = await new ToolExecutor().execute(edit({ path: 'a.ts', old_string: 'const b = 2;', new_string: 'const b = 3;' }), contextFor());
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('const a = 1;\nconst b = 3;\n');
  });

  it('still refuses an edit with neither pair of names for its text', async () => {
    const result = await new ToolExecutor().execute(edit({ edits: [{ path: 'a.ts', reason: 'x' }] }), contextFor());
    expect(result.isError).toBe(true);
    expect(await readFile(path.join(root, 'a.ts'), 'utf8')).toBe('const a = 1;\nconst b = 2;\n');
  });
});

describe('withEditNames', () => {
  it('fills a missing name from the other pair, and keeps a name that is already there', () => {
    expect(withEditNames({ path: 'a', old_string: 'x', new_string: 'y' })).toMatchObject({ search: 'x', replace: 'y' });
    expect(withEditNames({ path: 'a', search: 'x', replace: 'y', old_string: 'q' })).toMatchObject({ search: 'x', replace: 'y' });
    expect(withEditNames('text')).toBe('text');
  });

  it('reads the names of an edits list sent as a JSON string', () => {
    const list = readEdits('[{"path":"a.ts","old_string":"x","new_string":"y"}]');
    expect(list).toEqual([expect.objectContaining({ search: 'x', replace: 'y' })]);
  });
});
