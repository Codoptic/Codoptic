import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { runDiagramAgent, type DiagramEvent } from '../diagramAgent';

vi.mock('@/lib/agent/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent/providers')>();
  const chatTurnWithTools = vi.fn();
  return {
    ...actual,
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...(args as Parameters<typeof chatTurnWithTools>));
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const GOOD = 'Api [icon: server] {\n  Routes [icon: router]\n}\nStore [icon: database]\nRoutes > Store: reads';
const BROKEN = 'Routes [icon: router]\nRoutes > Missing: reads';
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-diagram-agent-'));
  await writeFile(path.join(root, 'index.js'), "import store from './store.js';\n", 'utf8');
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function run(script: Array<Partial<AssistantTurn>>): Promise<{ dsl: string | null; events: DiagramEvent[]; calls: number }> {
  let call = 0;
  mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
  const events: DiagramEvent[] = [];
  const { dsl } = await runDiagramAgent(
    { root, projectName: 'demo', kind: 'architecture', session: { id: 'openai', model: 'test', apiKey: '' } },
    (event) => events.push(event),
  );
  return { dsl, events, calls: call };
}

const read = turn({ toolCalls: [{ id: 'r1', name: 'read_file', input: { path: 'index.js' } }] });
const check = (dsl: string, id: string) => turn({ toolCalls: [{ id, name: 'compile_diagram', input: { dsl } }] });
const done = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Drew the API and its store.' } }] });

describe('runDiagramAgent', () => {
  it('returns the last diagram that passed its check, after fixing a failing one', async () => {
    const { dsl, events } = await run([read, check(BROKEN, 'c1'), check(GOOD, 'c2'), done]);
    expect(dsl).toBe(GOOD);
    expect(events.find((e) => e.type === 'result')).toMatchObject({ dsl: GOOD });
    expect(events.filter((e) => e.type === 'stage' && e.stage === 'compile' && e.status === 'progress').map((e) => (e as { message: string }).message)).toEqual([
      expect.stringMatching(/^NOT OK/),
      expect.stringMatching(/^OK/),
    ]);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('never returns a diagram whose check failed', async () => {
    const { dsl, events } = await run([read, check(BROKEN, 'c1'), turn({ stopReason: 'end_turn', text: 'Done.' })]);
    expect(dsl).toBeNull();
    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect(events.some((e) => e.type === 'result')).toBe(false);
  });

  it('accepts a diagram pasted in the answer only when it passes the check', async () => {
    const pasted = turn({ stopReason: 'end_turn', text: `Here it is:\n\`\`\`\n${GOOD}\n\`\`\`` });
    const { dsl } = await run([read, pasted]);
    expect(dsl).toBe(GOOD);
  });

  it('sends a reply with no tool call back before giving up, so a narrating model still draws', async () => {
    const narrate = turn({ stopReason: 'end_turn', text: 'I have read enough. Now I will write the diagram.' });
    const { dsl, calls } = await run([read, narrate, check(GOOD, 'c1'), done]);
    expect(dsl).toBe(GOOD);
    expect(calls).toBe(4);
  });
});
