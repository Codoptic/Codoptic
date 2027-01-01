import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { findOpenProof, reasonsGiven } from '../proofChecks';
import { goalApprovalTimeoutMs } from '../pendingToolApproval';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { Supervisor } from '../supervisor';

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-proof-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const files = new Map<string, string>();
async function put(all: Record<string, string>) {
  files.clear();
  for (const [name, text] of Object.entries(all)) {
    files.set(name, text);
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), text);
  }
}
const added = (file: string): [string, LedgerEntry] => [file, { beforeContent: '', afterContent: files.get(file) ?? '', deleted: false, existedBefore: false } as LedgerEntry];
const edited = (file: string, before: string): [string, LedgerEntry] => [file, { beforeContent: before, afterContent: files.get(file) ?? '', deleted: !files.has(file), existedBefore: true } as LedgerEntry];
const open = async (task: string, ledger: Array<[string, LedgerEntry]>) => (await findOpenProof({ root, task, ledger: new Map(ledger), files: [...files.keys()] })).map((item) => `${item.kind} ${item.path}`);

describe('what a run still owes', () => {
  it('names new modules no test imports, in JavaScript and Python', async () => {
    await put({
      'src/a.js': 'export const a = 1;', 'src/b.js': 'export const b = 1;', 'src/c.js': 'export const c = 1;', 'src/vite.config.js': 'export default {}',
      'app/one.py': 'x = 1', 'app/two.py': 'y = 1',
      'test/a.test.js': "import { a } from '@/src/a';\nconst { b } = require('../src/b');\n// c.js is described here",
      'tests/test_one.py': 'from app.one import x\n',
    });
    expect(await open('Build it.', [...files.keys()].map(added))).toEqual(['untested src/c.js', 'untested app/two.py']);
  });

  it('counts a test that runs a program as a command, and no other mention of a file', async () => {
    await put({
      'bin/todo.js': '1', 'src/cli.js': '1', 'src/store.js': '1', 'src/other.js': '1',
      'test/todo.test.js': "import { execSync } from 'node:child_process';\nconst out = execSync('node bin/todo.js add milk');",
      'test/cli.test.js': "import { execFileSync } from 'node:child_process';\nexecFileSync('node', [new URL('../src/cli.js', import.meta.url).pathname]);",
      'test/store.test.js': "import { it } from 'node:test';\n// src/store.js is described here",
    });
    expect(await open('Build it.', [...files.keys()].map(added))).toEqual(['untested src/store.js', 'untested src/other.js']);
  });

  it('asks nothing about one new module when the run wrote no test, but does about several', async () => {
    await put({ 'src/a.js': '1', 'src/b.js': '1', 'src/c.js': '1' });
    expect(await open('Add a.', [added('src/a.js')])).toEqual([]);
    expect(await open('Build it.', [added('src/a.js'), added('src/b.js'), added('src/c.js')])).toHaveLength(3);
  });

  it('names an edited file the request does not cover and nothing links to it', async () => {
    await put({ 'server/score.js': "import './util.js';", 'server/util.js': '2', 'server/app.js': "import './score.js';", 'client/lib/exam.js': 'changed', 'package.json': '{}', 'README.md': 'x' });
    const ledger = [edited('server/score.js', 'old'), edited('server/util.js', 'old'), edited('server/app.js', 'old'), edited('client/lib/exam.js', 'old'), edited('package.json', ''), edited('README.md', '')];
    expect(await open('Fix the rounding in server/score.js.', ledger)).toEqual(['outside client/lib/exam.js']);
    expect(await open('Fix score.js and exam.js', ledger)).toEqual([]);
    expect(await open('Rebuild everything in server/ again.', ledger)).toEqual(['outside client/lib/exam.js']);
    // A request that names no place cannot be overstepped.
    expect(await open('Make it faster.', ledger)).toEqual([]);
  });

  it('names tests that were deleted, skipped or dropped, and not ones that were added', async () => {
    await put({ 'a.test.js': "it('x', f); it.skip('y', f);", 'b.test.js': "it('x', f);", 'c.test.js': "it('x', f); it('y', f); it('z', f);", 'test_d.py': '@pytest.mark.skip\ndef test_a(): pass\n' });
    const ledger = [edited('a.test.js', "it('x', f); it('y', f);"), edited('b.test.js', "it('x', f); it('y', f);"), edited('c.test.js', "it('x', f);"), edited('gone.test.js', "it('x', f);"), edited('test_d.py', 'def test_a(): pass\n')];
    const items = await findOpenProof({ root, task: '', ledger: new Map(ledger), files: [...files.keys()] });
    expect(items.map((item) => item.text)).toEqual([
      'a.test.js now skips 1 test', 'a.test.js has 1 fewer test than before', 'b.test.js has 1 fewer test than before', 'gone.test.js, an existing test file, was deleted', 'test_d.py now skips 1 test',
    ]);
  });

  it('takes only reasons that say something', () => {
    expect([...reasonsGiven([{ path: './a.js', reason: ' types only ' }, { path: 'b.js', reason: ' ' }, null, 'x'])]).toEqual([['a.js', 'types only']]);
  });

  it('an open item keeps the run from reading as verified', () => {
    const verdict = new Supervisor().reconcile({ ledgerSize: 1, coherence: [], validationRuns: [{ kind: 'test', command: 'npm test', status: 'passed', output: '', durationMs: 1 }], unresolvedEditFailures: '', openProof: ['src/c.js is new and no test file imports it'] } as never);
    expect(verdict.status).toBe('needs_review');
    expect(verdict.summary).toContain('src/c.js is new');
  });
});

describe('the completion gate', () => {
  const turn = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
  const finish = (extra = {}) => turn('attempt_completion', { success: true, completedOriginalRequest: true, summary: 'Done.', ...extra });
  const write = turn('create_files', { files: ['a', 'b', 'c'].map((name) => ({ path: `src/${name}.js`, reason: 'new', content: `export const ${name} = 1;\n` })), complete: true });

  async function run(turns: AssistantTurn[]) {
    let at = 0;
    let last: ChatMessage[] = [];
    vi.mocked(chatTurnWithTools).mockReset().mockImplementation(async (...args: unknown[]) => {
      last = structuredClone(args.find((item) => Array.isArray(item)) as ChatMessage[]);
      return turns[at++] ?? finish();
    });
    const ctx = {
      root, runId: 'run-proof', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System.', 'Task: build');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(20, 20), task: 'build' });
    return { ctx, result, turns: at, sentBack: last.flatMap((message) => message.toolResults ?? []).filter((item) => item.content.startsWith('Cannot complete yet. These are open')) };
  }

  it('sends the run back twice, then lets it end', async () => {
    const { result, sentBack } = await run([write, finish(), finish(), finish()]);
    expect(sentBack).toHaveLength(2);
    expect(sentBack[0]!.content).toContain('src/b.js is new and no test file imports or runs it');
    expect(result).toMatchObject({ completed: true, success: true });
  });

  it('accepts reasons, and keeps them for the person', async () => {
    const { ctx, sentBack } = await run([write, finish(), finish({ leftAsIs: ['a', 'b', 'c'].map((name) => ({ path: `src/${name}.js`, reason: 'a constant' })) })]);
    expect(sentBack).toHaveLength(1);
    expect(ctx.leftAsIs?.get('src/a.js')).toBe('a constant');
  });
});

describe('approvals in a goal run', () => {
  it('have a ten minute limit unless one is set', () => {
    expect(goalApprovalTimeoutMs({})).toBe(600_000);
    expect(goalApprovalTimeoutMs({ CODE_SPACE_APPROVAL_TIMEOUT_MS: '5000' })).toBe(5_000);
  });

  it('are declined when nobody answers, and the run goes on', async () => {
    const { ToolExecutor } = await import('../toolExecutor');
    const events: Array<[string, Record<string, unknown>]> = [];
    const result = await new ToolExecutor().execute({ id: 'c1', name: 'create_directory', input: { path: 'made' } }, {
      root, runId: 'run-late', autonomy: 'approval_required', approvalTimeoutMs: 30, emit: () => {}, emitRuntime: async (type: string, payload: Record<string, unknown>) => void events.push([type, payload]),
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    } as unknown as CodeAgentContext);
    expect(result).toMatchObject({ refused: 'unanswered', isError: true, recoverable: true });
    expect(result.content).toMatch(/counts as declined\. Do not ask for it again/);
    expect(events.find(([type]) => type === 'tool.approval.required')?.[1].expiresAt).toBeGreaterThan(Date.now() - 1_000);
    expect(events.at(-1)?.[0]).toBe('tool.approval.timeout');
  });
});
