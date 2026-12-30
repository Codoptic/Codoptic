import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import type { ChangeJudge } from '../changeAsked';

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
const model = vi.mocked(chatTurnWithTools);
const SOURCE = 'function subtract(a, b) {\n  return a + b;\n}\n';
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(process.cwd(), '.tmp-change-asked-')); await writeFile(path.join(dir, 'calc.js'), SOURCE); model.mockReset(); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const says = (text: string) => turn({ text, stopReason: 'end_turn' });
const call = (name: string, input: Record<string, unknown>, id = name) => turn({ toolCalls: [{ id, name, input }] });
const fix = (id: string) => call('edit_file', { edits: [{ path: 'calc.js', search: 'return a + b;', replace: 'return a - b;' }] }, id);
const done = call('attempt_completion', { success: true, summary: 'You are welcome.', completedOriginalRequest: true });

async function run(message: string, judge: Partial<ChangeJudge> | undefined, script: AssistantTurn[], extra: Partial<CodeAgentContext> = {}) {
  let at = 0;
  model.mockImplementation(async () => script[Math.min(at++, script.length - 1)]!);
  const ctx = {
    root: dir, runId: 'run-asked', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', userRequest: message, runStartedAt: Date.now(),
    emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(['calc.js']), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-asked'),
    ...(judge ? { changeJudge: { begin: () => {}, wanted: async () => true, answered: async () => false, ...judge } } : {}), ...extra,
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', `Task: ${message}`);
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: message, requireCompletionCall: true });
  return { result, calls: at, file: await readFile(path.join(dir, 'calc.js'), 'utf8'), said: loop.messages.flatMap((item) => (item.toolResults ?? []).map((entry) => entry.content)).join('\n') };
}

describe('a request that asks for no change', () => {
  it('leaves the files alone however often the model tries to edit, and says what to do instead', async () => {
    const { file, said, result } = await run('Thanks, that is all for now.', { wanted: async () => false }, [fix('a'), fix('b'), fix('c'), done]);
    expect(file).toBe(SOURCE);
    expect(said).toMatch(/asks for no change to the files.*"Thanks, that is all for now\."/s);
    expect(said).toMatch(/offer to do it; the person decides/);
    expect(result.success).toBe(true);
  });

  it('ends with the first reply when that is the answer, with no second call', async () => {
    const { result, calls } = await run('What is 17 times 3?', { answered: async () => true }, [says('51')]);
    expect(calls).toBe(1);
    expect(result).toMatchObject({ success: true, summary: '51' });
  });

  it('still sends back a reply that only says what comes next', async () => {
    const { calls } = await run('What does calc.js do?', { answered: async () => false }, [says('Let me read calc.js.'), done]);
    expect(calls).toBeGreaterThan(1);
  });
});

describe('a request that does ask for a change', () => {
  it('is edited as before', async () => {
    const { file } = await run('subtract is broken', { wanted: async () => true }, [fix('a'), done]);
    expect(file).toContain('return a - b;');
  });

  it('is not judged where work is certain: with no judge the run is as it was', async () => {
    const { file } = await run('Go on.', undefined, [fix('a'), done]);
    expect(file).toContain('return a - b;');
  });

  it('is not held to the first message once files were changed', async () => {
    const wanted = vi.fn(async () => true);
    await run('Fix it.', { wanted }, [fix('a'), call('create_files', { files: [{ path: 'b.js', content: 'x\n' }] }), done]);
    expect(wanted).toHaveBeenCalledTimes(1);
  });
});
