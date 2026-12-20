// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { isOpenEndedRequest } from '../openEndedRequest';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { alreadyRead } from './alreadyRead';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});
const mockedTurn = vi.mocked(chatTurnWithTools);

// G1 on 49d5d49 (ambiguous-ask#4, #5): given "Add caching." with three modules it could mean, the model explored for
// 40 calls and edited four files instead of asking. A very short, open-ended request now holds the first edit once.

describe('isOpenEndedRequest', () => {
  it('is true for a terse request that names no place and no thing', () => {
    for (const text of ['Add caching.', 'add caching', 'Implement logging', 'Make it faster', 'Improve performance', 'Add tests.', 'Optimize this']) {
      expect(isOpenEndedRequest(text), text).toBe(true);
    }
  });
  it('is false for a request that points at something, or says more', () => {
    for (const text of [
      'Rename total to subtotal in src/cart.mjs',
      'Add caching to getWeather in src/api.mjs',
      'Fix the failing test',
      'Add a retry to fetchUser()',
      'Create a README',
      'Add caching to the weather lookup so repeated calls for one city skip the network',
      'Add `cache.mjs`',
      'Bump version to 2',
      '',
    ]) {
      expect(isOpenEndedRequest(text), text).toBe(false);
    }
  });
});

let root: string;
beforeEach(async () => {
  mockedTurn.mockReset();
  root = await mkdtemp(path.join(process.cwd(), '.tmp-open-ended-'));
  await writeFile(path.join(root, 'api.mjs'), 'export const a = 1;\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ctx = (): CodeAgentContext =>
  ({
    root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  }) as unknown as CodeAgentContext;
const edit = (id: string) => ({ id, name: 'edit_file', input: { edits: [{ path: 'api.mjs', search: 'a = 1', replace: 'a = 2', reason: 't' }] } });

async function run(request: string | undefined) {
  const results: string[] = [];
  let call = 0;
  mockedTurn.mockImplementation(async (_s, messages) => {
    call += 1;
    for (const m of messages as Array<{ toolResults?: Array<{ content: string }> }>) for (const r of m.toolResults ?? []) if (!results.includes(r.content)) results.push(r.content);
    if (call === 1) return { text: '', stopReason: 'tool_use', toolCalls: [edit('e1')] } as AssistantTurn;
    if (call === 2) return { text: '', stopReason: 'tool_use', toolCalls: [edit('e2')] } as AssistantTurn;
    return { text: 'done', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn;
  });
  const loop = new CodeAgentLoop();
  loop.seed('system', request ?? 'whatever', request);
  await loop.run(ctx(), { session: { id: 'openai', model: 'gpt-4o', apiKey: '' }, budget: new ToolBudget(20, 40) });
  return { results, file: await readFile(path.join(root, 'api.mjs'), 'utf8') };
}

describe('the edits of an open-ended request', () => {
  // QA pass 3 exec probe 4: held once, the model repeated the call as "one obvious reading" and edited without asking. Decided with
  // the user: the hold stays until the model has asked.
  it('are held with a note to ask, and a repeated call does not get through', async () => {
    const { results, file } = await run('Add caching.');
    expect(results[0]).toMatch(/open-ended/);
    expect(results[0]).toMatch(/ask_clarifying_questions/);
    expect(results[0]).not.toMatch(/repeat this same call/i);
    // The model sent the same edit twice; the file is untouched, so both were held.
    expect(file).toBe('export const a = 1;\n');
  });

  it('stop for the question, with the file unchanged, when the model asks after being held', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call === 1) return { text: '', stopReason: 'tool_use', toolCalls: [edit('e1')] } as AssistantTurn;
      if (call === 2) return { text: '', stopReason: 'tool_use', toolCalls: [{ id: 'q1', name: 'ask_clarifying_questions', input: { questions: [{ question: 'Faster how?', options: [{ label: 'Cache results' }, { label: 'Fewer loops' }] }] } }] } as AssistantTurn;
      return { text: 'done', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn;
    });
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Make it faster', 'Make it faster');
    const result = await loop.run(ctx(), { session: { id: 'openai', model: 'gpt-4o', apiKey: '' }, budget: new ToolBudget(20, 40) });
    expect(result.stopReason).toBe('awaiting_user');
    expect(await readFile(path.join(root, 'api.mjs'), 'utf8')).toBe('export const a = 1;\n');
  });

  it('cannot wedge the run: after six holds the edit goes through', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call <= 7) return { text: '', stopReason: 'tool_use', toolCalls: [edit(`e${call}`)] } as AssistantTurn;
      return { text: 'done', toolCalls: [], stopReason: 'end_turn' } as AssistantTurn;
    });
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Add caching.', 'Add caching.');
    await loop.run(ctx(), { session: { id: 'openai', model: 'gpt-4o', apiKey: '' }, budget: new ToolBudget(30, 60) });
    expect(await readFile(path.join(root, 'api.mjs'), 'utf8')).toBe('export const a = 2;\n');
  });

  it('does not touch a specific request', async () => {
    const { results, file } = await run('Change a to 2 in api.mjs');
    expect(results.some((text) => /open-ended/.test(text))).toBe(false);
    expect(file).toBe('export const a = 2;\n');
  });

  it('is off when the loop was not told the raw request (a resumed thread, a helper)', async () => {
    const { results } = await run(undefined);
    expect(results.some((text) => /open-ended/.test(text))).toBe(false);
  });
});
