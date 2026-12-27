import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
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
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };
const NEVER = (): Promise<AssistantTurn> => new Promise<AssistantTurn>(() => undefined);

function finish(summary: string): AssistantTurn {
  return { text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] };
}

function marked(messages: unknown, marker: string): boolean {
  return JSON.stringify(messages).includes(marker);
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

type RuntimeEvent = { type: string; payload: unknown; createdAt?: number };

let tmpDir: string;
let runners: SubagentRunner[] = [];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-helper-restart-'));
  runners = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  for (const runner of runners) runner.dispose();
  await rm(tmpDir, { recursive: true, force: true });
});

/** A parent context whose runtime events go to `events`, so a second runner can read them as a restart would. */
function parentWith(runId: string, events: RuntimeEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId,
    projectId: 'proj-1',
    sessionId: 'sess-1',
    autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async (type, payload) => {
      events.push({ type, payload, createdAt: Date.now() });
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

describe('helpers across a restart of the run (F1)', () => {
  it('gives the main agent a finished helper report once, and names a cut-off helper once', async () => {
    const events: RuntimeEvent[] = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (marked(messages, 'FIN-ONE')) return finish('FINISHED-ONE report');
      if (marked(messages, 'HANG-TWO')) return NEVER();
      throw new Error('unexpected model call');
    });
    const before = new SubagentRunner(parentWith('run-restart', events), SESSION, 'demo');
    runners.push(before);
    const first = await before.spawn({ role: 'explorer', task: 'FIN-ONE look', background: true });
    const second = await before.spawn({ role: 'explorer', task: 'HANG-TWO look', background: true });
    await until(() => before.views().find((view) => view.id === first.helperId)?.state === 'done');

    // The server restarts: a fresh runner for the same run reads the events the first one wrote.
    const after = new SubagentRunner(parentWith('run-restart', events), SESSION, 'demo', { loadEvents: async () => events });
    runners.push(after);
    await after.ready();

    const waited = await after.wait([first.helperId!], { mode: 'all', timeoutMs: 1000 });
    expect(waited.text).toContain('FINISHED-ONE report');
    // The report was given in the wait: the next turn's notes do not repeat it, but they do name the cut-off helper, once.
    const notes = after.takeNotes();
    expect(notes).not.toContain('FINISHED-ONE report');
    expect(notes).toContain(second.helperId!);
    expect(notes).toMatch(/cut off/);
    expect(after.takeNotes()).not.toContain(second.helperId!);

    // A restart again must not give the same report a second time.
    const later = new SubagentRunner(parentWith('run-restart', events), SESSION, 'demo', { loadEvents: async () => events });
    runners.push(later);
    await later.ready();
    expect(later.takeNotes()).not.toContain('FINISHED-ONE report');

    const messaged = after.message(second.helperId!, 'are you there?');
    expect(messaged.ok).toBe(false);
    expect(messaged.text).toMatch(/cut off/);
  });
});
