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
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });

let tmpDir: string;
let runtimeEvents: Array<{ type: string; payload: Record<string, unknown> }>;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-subagent-helperid-'));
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
      runtimeEvents.push({ type, payload: (payload ?? {}) as Record<string, unknown> });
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

describe('tool events name their helper', () => {
  it('gives each tool event of a helper the helper id, as the helper announced it', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'src.ts' } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: true, summary: 'src.ts exports x.' } }] }));

    const runner = new SubagentRunner(makeParent(), { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    await runner.spawn({ role: 'explorer', task: 'Inspect src.ts' });

    const started = runtimeEvents.find((event) => event.type === 'subagent.started');
    const helperId = started?.payload.helperId;
    expect(typeof helperId).toBe('string');
    const toolEvents = runtimeEvents.filter((event) => event.type.startsWith('tool.'));
    expect(toolEvents.length).toBeGreaterThan(0);
    for (const event of toolEvents) expect(event.payload.helperId).toBe(helperId);
  });
});
