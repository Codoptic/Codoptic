import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
const MIN = 60_000;
let now = 0;
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-subagent-samefile-'));
  mockedTurn.mockReset();
  now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tmpDir, { recursive: true, force: true });
});

/** One model turn at the pretend time `at`, calling one tool. */
function step(at: number, name: string, input: unknown): AssistantTurn {
  return { text: '', stopReason: 'tool_use', toolCalls: [{ id: `c${at}-${name}`, name, input }] } as AssistantTurn;
}
const finish: AssistantTurn = { text: '', stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Edited src/a.ts.' } }] } as AssistantTurn;

/** Runs a helper whose turns happen at the given pretend times, and returns its result and the notes the main agent is given. */
async function runHelper(turns: Array<[number, AssistantTurn]>) {
  await writeFile(path.join(tmpDir, 'src-a.ts'), 'export const a = 1;\n', 'utf8');
  const queue = [...turns];
  mockedTurn.mockImplementation(async () => {
    const next = queue.shift();
    if (!next) return finish;
    now = next[0];
    return next[1];
  });
  const parent: CodeAgentContext = {
    root: tmpDir, runId: 'run-1', projectId: 'proj-1', sessionId: 'sess-1', autonomy: 'full_access_local',
    emit: () => {}, emitRuntime: async () => {}, ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(),
    editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(),
    permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
  const runner = new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
  // A background helper is tracked, so its notes reach the main agent; a foreground one is not (audit F4).
  const begun = await runner.spawn({ role: 'implementer', task: 'Change src/a.ts', background: true });
  const result = (await runner.awaitHelper(begun.helperId!))!;
  const notes = runner.takeNotes();
  return { result, notes };
}

const edit = (file: string) => ({ edits: [{ path: file, search: 'export const a = 1;', replace: `export const a = ${Math.random()};`, reason: 'tune' }] });

describe('a helper that keeps changing one file with no check', () => {
  it('is noted once after thirty minutes, counting the edits in its edits list, and is not ended', async () => {
    const { result, notes } = await runHelper([
      [0 * MIN, step(0, 'edit_file', edit('src-a.ts'))],
      [10 * MIN, step(10, 'edit_file', edit('src-a.ts'))],
      [20 * MIN, step(20, 'edit_file', edit('src-a.ts'))],
      [31 * MIN, step(31, 'edit_file', edit('src-a.ts'))],
    ]);
    expect(notes.match(/has worked on src-a\.ts for 31 min/g)).toHaveLength(1);
    expect(result.success).toBe(true);
  });

  it('gives no note when a check ran in between', async () => {
    const { notes, result } = await runHelper([
      [0 * MIN, step(0, 'edit_file', edit('src-a.ts'))],
      [10 * MIN, step(10, 'edit_file', edit('src-a.ts'))],
      [15 * MIN, step(15, 'run_command', { command: 'node --test' })],
      [20 * MIN, step(20, 'edit_file', edit('src-a.ts'))],
      [31 * MIN, step(31, 'edit_file', edit('src-a.ts'))],
    ]);
    expect(notes).not.toContain('has worked on');
    expect(result.success).toBe(true);
  });
});
