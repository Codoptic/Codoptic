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
import { forgetMissingModels } from '@/lib/agent/utils/modelMissing';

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
const CHEAP = 'groq/cheap-missing';
const MAIN = 'nvidia/main-model';

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

let tmpDir: string;
let runtimeEvents: Array<{ type: string; payload: unknown }>;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-missing-model-'));
  runtimeEvents = [];
  mockedTurn.mockReset();
  forgetMissingModels();
  process.env.CODE_SPACE_CHEAP_MODEL = CHEAP;
});

afterEach(async () => {
  delete process.env.CODE_SPACE_CHEAP_MODEL;
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-missing',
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

/** The cheap model answers 404 (not found for this key); the main model answers normally. */
function gatewayWithoutCheapModel() {
  mockedTurn.mockImplementation(async (params: { model: string }) => {
    if (params.model === CHEAP) {
      throw Object.assign(new Error('model not found for this key'), { status: 404 });
    }
    const done = mockedTurn.mock.calls.filter((call) => (call[0] as { model: string }).model === MAIN).length;
    return done % 2 === 1
      ? turn({ toolCalls: [{ id: `t${done}`, name: 'read_file', input: { path: 'src.ts' } }] })
      : turn({ stopReason: 'end_turn', toolCalls: [{ id: `c${done}`, name: 'attempt_completion', input: { success: true, summary: 'src.ts exports x.' } }] });
  });
}

describe('a missing cheap model', () => {
  it('continues the helper on the run model instead of failing it', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    gatewayWithoutCheapModel();
    const runner = new SubagentRunner(makeParent(), { id: 'freerouter', model: MAIN, apiKey: '' }, 'demo');

    const result = await runner.spawn({ role: 'explorer', task: 'Inspect src.ts' });

    expect(result.success).toBe(true);
    expect(mockedTurn.mock.calls.some((call) => (call[0] as { model: string }).model === MAIN)).toBe(true);
  });

  it('says so once in the run and does not retry the cheap model for the next helper', async () => {
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const x = 1;\n', 'utf8');
    gatewayWithoutCheapModel();
    const parent = makeParent();
    const runner = new SubagentRunner(parent, { id: 'freerouter', model: MAIN, apiKey: '' }, 'demo');

    await runner.spawn({ role: 'explorer', task: 'Inspect src.ts once' });
    const cheapCallsAfterFirst = mockedTurn.mock.calls.filter((call) => (call[0] as { model: string }).model === CHEAP).length;
    const second = await runner.spawn({ role: 'explorer', task: 'Inspect src.ts again' });

    expect(second.success).toBe(true);
    const cheapCallsAfterSecond = mockedTurn.mock.calls.filter((call) => (call[0] as { model: string }).model === CHEAP).length;
    expect(cheapCallsAfterSecond).toBe(cheapCallsAfterFirst);
    const notes = runtimeEvents.filter((event) => event.type === 'run.notice' && JSON.stringify(event.payload).includes(CHEAP));
    expect(notes).toHaveLength(1);
  });
});
