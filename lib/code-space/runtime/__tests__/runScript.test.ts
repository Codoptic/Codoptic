import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { runScript } from '../scriptSandbox';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { saveRules } from '../permissionRules';
import { listParkedToolCalls, resetPendingApprovals, resolveApproval } from '../pendingToolApproval';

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
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const done = turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: false, summary: 'Done.' } }] });
const echo = { isMutating: () => false, call: async (name: string, args: Record<string, unknown>) => ({ ok: true, content: `${name}:${String(args.path)}` }) };

describe('the script sandbox', () => {
  it('returns values and printed lines, and runs reads together', async () => {
    let now = 0;
    let most = 0;
    const outcome = await runScript({
      isMutating: () => false,
      call: async (_name, args) => {
        most = Math.max(most, (now += 1));
        await new Promise((resolve) => setTimeout(resolve, 5));
        now -= 1;
        return { ok: true, content: String(args.path) };
      },
      code: "const all = await Promise.all(['a','b','c'].map((path) => tools.read_file({ path })));\nconsole.log('n', all.length);\nreturn { all };",
    });
    expect(JSON.parse(outcome.value!)).toEqual({ all: ['a', 'b', 'c'] });
    expect(outcome.logs).toBe('n 3\n');
    expect(most).toBe(3);
  });

  it('has no way out except its tools', async () => {
    const outcome = await runScript({ ...echo, code: "return ['require','process','fetch','setTimeout','Buffer','WebAssembly','module'].filter((name) => typeof globalThis[name] !== 'undefined')" });
    expect(JSON.parse(outcome.value!)).toEqual([]);
    expect((await runScript({ ...echo, code: "return (await import('node:fs')).readFileSync('/etc/hosts')" })).error).toBeTruthy();
    expect((await runScript({ ...echo, code: "return tools.read_file.constructor('return process')()" })).error).toMatch(/process/);
  });

  it('stops a script that never ends, waits forever, or calls without limit', async () => {
    expect((await runScript({ ...echo, maxBusyMs: 100, code: 'while (true) {}' })).error).toMatch(/computed for more than/);
    expect((await runScript({ ...echo, maxBusyMs: 100, code: "await tools.x({}); while (true) { try { while (true) {} } catch {} }" })).error).toMatch(/computed for more than/);
    expect((await runScript({ ...echo, code: 'await new Promise(() => {})' })).error).toMatch(/nothing will settle/);
    expect((await runScript({ ...echo, maxCalls: 3, code: 'for (;;) await tools.x({})' })).error).toMatch(/at most 3 tool calls/);
    expect((await runScript({ ...echo, code: "let s = 'x'; for (;;) s += s;" })).error).toBeTruthy();
  });

  it('names the line of an error, and a failed call can be caught', async () => {
    expect((await runScript({ ...echo, code: '\n\nnope();' })).error).toMatch(/nope.*line 3/);
    expect((await runScript({ ...echo, code: 'const = 1' })).error).toMatch(/SyntaxError/);
    const caught = await runScript({ isMutating: () => false, call: async () => ({ ok: false, content: 'no such file' }), code: 'try { await tools.read_file({}) } catch (error) { return error.message }' });
    expect(caught.value).toBe('read_file: no such file');
  });

  it('runs a change alone and in order', async () => {
    const log: string[] = [];
    await runScript({
      isMutating: (name) => name === 'edit',
      call: async (name) => {
        log.push(`+${name}`);
        await new Promise((resolve) => setTimeout(resolve, 3));
        log.push(`-${name}`);
        return { ok: true, content: '' };
      },
      code: 'await Promise.all([tools.a({}), tools.b({}), tools.edit({}), tools.c({})])',
    });
    expect(log).toEqual(['+a', '+b', '-a', '-b', '+edit', '-edit', '+c', '-c']);
  });

  it('stops with the run', async () => {
    const stop = new AbortController();
    const running = runScript({ ...echo, signal: stop.signal, call: () => new Promise(() => {}), code: 'await tools.x({})' });
    setTimeout(() => stop.abort(), 5);
    await expect(running).rejects.toThrow('Aborted');
  });
});

describe('run_script in the agent loop', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(process.cwd(), '.tmp-run-script-'));
    mockedTurn.mockReset();
    resetPendingApprovals();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function drive(turns: AssistantTurn[], over: Partial<CodeAgentContext> = {}) {
    let at = 0;
    const seen: ChatMessage[][] = [];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const input = args.find((item) => item && typeof item === 'object' && 'messages' in (item as object)) as { messages: ChatMessage[] } | undefined;
      const messages = input?.messages ?? (args.find((item) => Array.isArray(item)) as ChatMessage[]);
      seen.push(structuredClone(messages));
      return turns[at++] ?? done;
    });
    const events: Array<{ type: string; tool?: string; toolCallId?: string }> = [];
    const ctx = {
      root, runId: 'run-script', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: (event: never) => void events.push(event), emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), ...over,
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: do it');
    const budget = new ToolBudget(10, 20);
    await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget, task: 'do it' });
    const results = seen.at(-1)!.flatMap((message) => message.toolResults ?? []);
    return { ctx, events, budget, seen, results };
  }
  const script = (code: string) => turn({ toolCalls: [{ id: 's1', name: 'run_script', input: { code } }] });

  it('reads, edits and runs commands in one turn, each call counted and recorded as its own', async () => {
    for (const name of ['a', 'b']) await writeFile(path.join(root, `${name}.txt`), `old ${name}\n`);
    const { ctx, events, budget, seen, results } = await drive([script(`
      const texts = await Promise.all(['a.txt', 'b.txt'].map((path) => tools.read_file({ path })));
      for (const path of ['a.txt', 'b.txt']) await tools.edit_file({ path, search: 'old', replace: 'new' });
      const shown = await tools.run_command({ command: 'cat a.txt b.txt; exit 3' });
      return [raw(texts[0]), shown];`)]);
    expect(await readFile(path.join(root, 'b.txt'), 'utf8')).toBe('new b\n');
    expect(results[0]!.content).toContain('5 tool calls');
    expect(results[0]!.content).toContain('new a');
    expect(results[0]!.isError).toBeFalsy();
    expect([...ctx.ledger.keys()].sort()).toEqual(['a.txt', 'b.txt']);
    expect(budget.mutationsUsed).toBeGreaterThanOrEqual(2);
    expect(events.filter((event) => event.type === 'tool_start').map((event) => event.toolCallId)).toEqual(['s1', 's1.1', 's1.2', 's1.3', 's1.4', 's1.5']);
    expect(seen).toHaveLength(2);
  });

  it('an allow rule for the script does not approve the commands inside it', async () => {
    vi.stubEnv('CODOPTIC_STATE_DIR', path.join(root, '.state'));
    await saveRules(root, { allow: ['run_script'], ask: [], deny: [] });
    const running = drive([script("return await tools.create_directory({ path: 'made' })")], { autonomy: 'approval_required' });
    for (let i = 0; i < 200 && !listParkedToolCalls('run-script').length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const [parked] = listParkedToolCalls('run-script');
    expect(parked).toMatchObject({ toolCallId: 's1.1' });
    resolveApproval('s1.1', 'rejected');
    const { results } = await running;
    expect(results[0]).toMatchObject({ isError: true });
    expect(results[0]!.content).toContain('User rejected');
  });

  it('refuses tools that end the run, are not offered, or need the next reply', async () => {
    const { results } = await drive([script(`
      const tries = [['attempt_completion', {}], ['spawn_subagent', {}], ['no_such', {}], ['create_files', { files: [{ path: 'x.txt', reason: 'r' }] }]];
      return (await Promise.allSettled(tries.map(([name, args]) => tools[name](args)))).map((item) => item.reason.message);`)]);
    const shown = results[0]!.content;
    expect(shown).toMatch(/attempt_completion: this tool cannot be called/);
    expect(shown).toMatch(/spawn_subagent: this tool cannot be called/);
    expect(shown).toMatch(/no such tool here/);
    expect(shown).toMatch(/every file needs its content/);
  });

  it('says what already changed when a script fails half way', async () => {
    await writeFile(path.join(root, 'a.txt'), 'old\n');
    const { results } = await drive([script("await tools.read_file({ path: 'a.txt' }); await tools.edit_file({ path: 'a.txt', search: 'old', replace: 'new' }); throw new Error('boom')")]);
    expect(results[0]!.isError).toBe(true);
    expect(results[0]!.content).toMatch(/boom[\s\S]*stay in effect[\s\S]*edit_file a\.txt/);
  });

  it('reads several files in one call and keeps the good ones when one is missing', async () => {
    await writeFile(path.join(root, 'a.txt'), 'alpha\n');
    await writeFile(path.join(root, '.env'), 'TOKEN=abc\n');
    await writeFile(path.join(root, 'private.txt'), 'hidden\n');
    vi.stubEnv('CODOPTIC_STATE_DIR', path.join(root, '.state'));
    await saveRules(root, { allow: [], ask: [], deny: ['read_file(private.txt)'] });
    const { results, ctx } = await drive([turn({ toolCalls: [{ id: 'r', name: 'read_file', input: { paths: ['a.txt', 'missing.txt', '.env', 'private.txt'] } }] })]);
    expect(results[0]!.content).toContain('alpha');
    expect(results[0]!.content).toContain('Cannot read missing.txt');
    expect(results[0]!.content).not.toContain('abc');
    expect(results[0]!.content).not.toContain('hidden');
    expect(results[0]!.isError).toBeFalsy();
    expect(ctx.readFiles.has('a.txt')).toBe(true);
  });

  it('points at an unchanged file already in the thread, then gives it in full if asked again', async () => {
    const file = path.join(root, 'big.txt');
    await writeFile(file, 'some words here\n'.repeat(300));
    const read = (id: string) => turn({ toolCalls: [{ id, name: 'read_file', input: { path: 'big.txt' } }] });
    const edit = turn({ toolCalls: [{ id: 'e', name: 'run_command', input: { command: 'echo more >> big.txt' } }] });
    const { results } = await drive([read('1'), read('2'), read('3'), edit, read('4')]);
    const by = Object.fromEntries(results.map((item) => [item.toolCallId, item.content]));
    expect(by['1']!.length).toBeGreaterThan(4_000);
    expect(by['2']).toMatch(/^Unchanged since you read it: big\.txt/);
    expect(by['3']!.length).toBeGreaterThan(4_000);
    expect(by['4']).toContain('more');
  });

  it('tells the model when a background job has finished', async () => {
    const { seen } = await drive([
      turn({ toolCalls: [{ id: 'b', name: 'run_command', input: { command: 'sleep 0.1; exit 4', background: true } }] }),
      turn({ toolCalls: [{ id: 'w', name: 'run_command', input: { command: 'sleep 0.8' } }] }),
    ]);
    expect(seen.at(-1)!.some((message) => /Background job \S+ has finished \(exit code 4\)/.test(message.content))).toBe(true);
  });
});
