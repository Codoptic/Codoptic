import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findNearMatch } from '@/lib/code-space/agent/editBlocks';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

// A SEARCH a character or two off, in one place, applies and the result says what differed. Two places that are both
// close, or a SEARCH that is only roughly similar, still fail: nothing is guessed.

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-near-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(): CodeAgentContext {
  const events: AgentSSEEvent[] = [];
  return {
    root: tmpDir,
    runId: 'run-near',
    projectId: 'proj-near',
    sessionId: 'sess-near',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  };
}

const edit = (search: string, replace: string) => ({ id: 'e', name: 'edit_file', input: { edits: [{ path: 'src.ts', search, replace, reason: 'fix' }] } });

describe('a near-miss SEARCH', () => {
  it('applies a one-place typo and says which lines differed', async () => {
    const original = 'function total(items) {\n  let sum = 0;\n  for (const item of items) sum += item.price;\n  return sum;\n}\n';
    await writeFile(path.join(tmpDir, 'src.ts'), original, 'utf8');
    const result = await new ToolExecutor().execute(edit('  let sum = 0;\n  for (const item of items) sum += item.pirce;\n  return sum;', '  let sum = 0;\n  for (const item of items) sum += item.price * item.qty;\n  return sum;'), makeContext());
    expect(result.isError).toBeFalsy();
    expect(result.content).toMatch(/was not an exact match. It was applied to file lines 2-4/);
    expect(result.content).toMatch(/file line 3 has "for \(const item of items\) sum \+= item\.price;", SEARCH has "for \(const item of items\) sum \+= item\.pirce;"/);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toContain('item.price * item.qty');
  });

  it('applies a one-character typo in a single-line SEARCH', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'const answer = 42;\n', 'utf8');
    const result = await new ToolExecutor().execute(edit('const answr = 42;', 'const answer = 43;'), makeContext());
    expect(result.isError).toBeFalsy();
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe('const answer = 43;\n');
  });

  it('is refused when two places are close, rather than guessed', async () => {
    const original = 'function a() {\n  let total = 0;\n  total += prices;\n  return total;\n}\nfunction b() {\n  let total = 0;\n  total += price2;\n  return total;\n}\n';
    await writeFile(path.join(tmpDir, 'src.ts'), original, 'utf8');
    const result = await new ToolExecutor().execute(edit('  let total = 0;\n  total += price;\n  return total;', '  let total = 1;\n  total += price;\n  return total;'), makeContext());
    expect(result.isError).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(original);
  });

  it('is refused when the SEARCH is only roughly like the file', async () => {
    const original = 'const alpha = compute(input);\nconst beta = other(input);\n';
    await writeFile(path.join(tmpDir, 'src.ts'), original, 'utf8');
    const result = await new ToolExecutor().execute(edit('const gamma = different(value, extra);', 'const gamma = 1;'), makeContext());
    expect(result.isError).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(original);
  });
});

describe('findNearMatch', () => {
  it('returns nothing for a short SEARCH such as a lone brace', () => {
    expect(findNearMatch('if (a) {\n  b();\n}\n', '}\n')).toBeNull();
  });
});
