import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { alreadyRead } from './alreadyRead';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

let tmpDir: string;
let runtimeEvents: Array<{ type: string; payload: unknown }>;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-subagent-'));
  runtimeEvents = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-1',
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async (type, payload) => {
      runtimeEvents.push({ type, payload });
    },
    ledger: new Map<string, LedgerEntry>(),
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

describe('SubagentRunner', () => {
  it('runs a read-only explorer in isolation and emits subagent lifecycle events', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'src.ts' } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, summary: 'src.ts exports x.' } }] }));

    const parent = makeParent();
    const runner = new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    const result = await runner.spawn({ role: 'explorer', task: 'Inspect src.ts' });

    expect(result.role).toBe('explorer');
    expect(result.success).toBe(true);
    expect(parent.ledger.size).toBe(0);
    expect(runtimeEvents.some((event) => event.type === 'subagent.started')).toBe(true);
    expect(runtimeEvents.some((event) => event.type === 'subagent.completed')).toBe(true);
  });

  it('merges a mutating subagent\'s ledger back into the parent context', async () => {
    const testFile = path.join(tmpDir, '.agent', 'tests', 'run-1', 't.ts');
    await mkdir(path.dirname(testFile), { recursive: true });
    await writeFile(testFile, 'old\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't0', name: 'read_file', input: { path: '.agent/tests/run-1/t.ts' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'edit_file', input: { edits: [{ path: '.agent/tests/run-1/t.ts', search: 'old', replace: 'const added = 1;', reason: 'add test' }] } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote a test.' } }] }));

    const parent = makeParent();
    const runner = new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    const result = await runner.spawn({ role: 'test-writer', task: 'Write a test under .agent/tests/run-1/' });

    expect(result.success).toBe(true);
    expect(parent.ledger.has('.agent/tests/run-1/t.ts')).toBe(true);
  });

  it('lets a helper take as many turns as its task needs', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), Array.from({ length: 400 }, (_, i) => `export const x${i} = ${i};`).join('\n'), 'utf8');
    let n = 0;
    mockedTurn.mockImplementation(async () => {
      n += 1;
      return n <= 200
        ? turn({ toolCalls: [{ id: `t${n}`, name: 'read_file', input: { path: 'src.ts', startLine: n, endLine: n + 1 } }] })
        : turn({ toolCalls: [{ id: 'end', name: 'attempt_completion', input: { success: true, summary: 'read it all' } }] });
    });
    const result = await new SubagentRunner(makeParent(), { id: 'openai', model: 'test', apiKey: '' }, 'demo').spawn({ role: 'explorer', task: 'read every line' });
    expect(result).toMatchObject({ success: true, summary: expect.stringContaining('read it all') });
    expect(n).toBe(201);
  });

  it('ends a helper whose finish is refused for the same reason over and over', async () => {
    let n = 0;
    mockedTurn.mockImplementation(async () => {
      n += 1;
      return n === 1
        ? turn({ toolCalls: [{ id: 'w', name: 'create_files', input: { files: [{ path: 'made.ts', content: 'export const a = 1;\n', reason: 'a' }] } }] })
        : turn({ toolCalls: [{ id: `d${n}`, name: 'attempt_completion', input: { success: true, summary: `done, wording ${n}` } }] });
    });
    const result = await new SubagentRunner(makeParent(), { id: 'openai', model: 'test', apiKey: '' }, 'demo').spawn({ role: 'implementer', task: 'write it', readOnly: false });
    expect(result.success).toBe(false);
    expect(result.summary).toContain('refused 5 times in a row');
    expect(n).toBe(6);
  });

  it('gives verifier run_command access without source editing tools', async () => {
    mockedTurn.mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't1', name: 'attempt_completion', input: { success: true, summary: 'Validation reviewed.' } }] }));

    const parent = makeParent();
    const runner = new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    const result = await runner.spawn({ role: 'verifier', task: 'Run validation checks', readOnly: false });

    const tools = mockedTurn.mock.calls[0]?.[2].map((tool) => tool.name) ?? [];
    expect(result.success).toBe(true);
    expect(result.advisory).toBe(false);
    expect(tools).toContain('run_command');
    expect(tools).not.toContain('edit_file');
    expect(tools).not.toContain('create_files');
  });

  it('sanitizes blocked subagent summaries before emitting lifecycle events', async () => {
    mockedTurn.mockResolvedValueOnce(turn({
      stopReason: 'end_turn',
      toolCalls: [{
        id: 't1',
        name: 'attempt_completion',
        input: {
          success: false,
          summary:
            'Reviewed the approved plan, but this run is constrained to suggest-only review and source edits are blocked. No source files were modified.',
        },
      }],
    }));

    const parent = makeParent();
    const runner = new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    const result = await runner.spawn({ role: 'docs-reader', task: 'Read the plan and docs' });
    const completed = runtimeEvents.find((event) => event.type === 'subagent.completed');

    expect(result.success).toBe(false);
    // The helper's own words, not a canned message chosen from them (keyword-gate audit #1).
    expect(result.summary).toBe('Reviewed the approved plan, but this run is constrained to suggest-only review and source edits are blocked. No source files were modified.');
    expect(completed?.payload).toMatchObject({ summary: `${result.summary}` });
    expect(JSON.stringify(completed?.payload)).not.toMatch(/success=false|summary=/);
  });
});

describe('a helper\'s report', () => {
  it('reaches the main agent whole, not cut to one short line', async () => {
    const report = `Findings:\n\n1. The rate limit is read in src/limit.ts:40.\n2. Next steps are listed in docs/plan.md.\n\n${'Detail that matters. '.repeat(60)}End.`;
    mockedTurn.mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't1', name: 'attempt_completion', input: { success: true, summary: report } }] }));
    const result = await new SubagentRunner(makeParent(), { id: 'openai', model: 'test', apiKey: '' }, 'demo').spawn({ role: 'docs-reader', task: 'Read the docs' });
    expect(result.summary).toBe(report);
  });
});

describe('minAutonomy', () => {
  it('never gives a child more autonomy than its parent', async () => {
    const { minAutonomy } = await import('../subagentRunner');
    expect(minAutonomy('suggest_only', 'auto_safe_tools')).toBe('suggest_only');
    expect(minAutonomy('approval_required', 'auto_safe_tools')).toBe('approval_required');
    expect(minAutonomy('full_access_local', 'auto_safe_tools')).toBe('auto_safe_tools');
    expect(minAutonomy('auto_safe_tools', 'suggest_only')).toBe('suggest_only');
  });
});

describe('mergeChildLedger', () => {
  it('keeps the parent original before-content but takes the child latest after-content', async () => {
    const { mergeChildLedger } = await import('../subagentRunner');
    const parent = new Map([['a.ts', { beforeContent: 'orig', afterContent: 'parent edit', deleted: false, existedBefore: true }]]);
    const child = new Map([
      ['a.ts', { beforeContent: 'parent edit', afterContent: 'child edit', deleted: false, existedBefore: true }],
      ['b.ts', { beforeContent: '', afterContent: 'new', deleted: false, existedBefore: false }],
    ]);
    mergeChildLedger(parent, child);
    expect(parent.get('a.ts')).toMatchObject({ beforeContent: 'orig', afterContent: 'child edit' });
    expect(parent.get('b.ts')).toMatchObject({ afterContent: 'new', existedBefore: false });
  });
});
