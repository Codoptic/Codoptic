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

import { readFile } from 'node:fs/promises';
import type { ToolSpec } from '@/lib/agent/providers';
import { readOnlyShellAvailable } from '../sandboxRuntime';
import { spawnSubagentTool } from '../tools/planTools';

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
let events: Array<{ type: string; payload: unknown }>;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-writer-'));
  events = [];
  mockedTurn.mockReset();
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir, runId: 'run-1', projectId: 'proj-1', sessionId: 'sess-1', autonomy: 'auto_safe_tools',
    emit: () => {},
    emitRuntime: async (type, payload) => { events.push({ type, payload }); },
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

describe('an implementer that owns files (re-bench sysC3: 87/199 from one long context)', () => {
  it('writes its own files in the parent tree, is refused any other, and its changes reach the parent ledger', async () => {
    const offered: string[][] = [];
    const results: string[] = [];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      offered.push((args[2] as ToolSpec[]).map((spec) => spec.name));
      const messages = args[1] as Array<{ toolResults?: Array<{ content: string }> }>;
      const last = messages.at(-1)?.toolResults?.[0]?.content;
      if (last) results.push(last);
      if (offered.length === 1) return turn({ toolCalls: [{ id: 'a', name: 'create_files', input: { files: [{ path: 'services/a.js', content: 'module.exports = { a: 1 };\n', reason: 'a' }] } }] });
      if (offered.length === 2) return turn({ toolCalls: [{ id: 'b', name: 'create_files', input: { files: [{ path: 'services/b.js', content: 'x\n', reason: 'b' }] } }] });
      return turn({ toolCalls: [{ id: 'c', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote services/a.js: exports a.' } }] });
    });
    const parent = makeParent();
    const runner = new SubagentRunner(parent, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    const result = await runner.spawn({ role: 'implementer', task: 'Write services/a.js from SPEC.md section 4.', ownedFiles: ['./services/a.js'] });

    expect(result.success).toBe(true);
    expect(await readFile(path.join(tmpDir, 'services/a.js'), 'utf8')).toBe('module.exports = { a: 1 };\n');
    expect(results[1]).toMatch(/Write allowlist rejected services\/b\.js/);
    await expect(readFile(path.join(tmpDir, 'services/b.js'), 'utf8')).rejects.toThrow();
    expect(parent.ledger.get('services/a.js')?.afterContent).toBe('module.exports = { a: 1 };\n');
    expect(offered[0]).toEqual(expect.arrayContaining(['read_file', 'edit_file', 'create_files', 'attempt_completion']));
    // Its shell, where there is one, holds the project read-only: files change only through the checked edit tools.
    expect(offered[0]!.includes('run_command')).toBe(readOnlyShellAvailable());
    expect(events.find((event) => event.type === 'subagent.started')?.payload).toMatchObject({ role: 'implementer', files: ['services/a.js'] });
  });

  it('runs writers one at a time, each after the one before has finished', async () => {
    const order: string[] = [];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const seed = (args[1] as Array<{ role: string; content: string }>).find((message) => message.role === 'user')?.content ?? '';
      const name = seed.includes('first') ? 'first' : 'second';
      order.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, name === 'first' ? 30 : 1));
      order.push(`${name}:end`);
      return turn({ toolCalls: [{ id: name, name: 'attempt_completion', input: { success: true, summary: name } }] });
    });
    const runner = new SubagentRunner(makeParent(), { id: 'openai', model: 'test', apiKey: '' }, 'demo');
    await Promise.all([
      runner.spawn({ role: 'implementer', task: 'the first module', ownedFiles: ['a.js'] }),
      runner.spawn({ role: 'implementer', task: 'the second module', ownedFiles: ['b.js'] }),
    ]);
    // Every model turn of the first writer comes before any of the second's.
    const lastFirst = order.lastIndexOf('first:end');
    expect(order.indexOf('second:start')).toBeGreaterThan(lastFirst);
  });

  it('offers a writer on a deadline connection create_files without a content field', async () => {
    let createFiles: ToolSpec | undefined;
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      createFiles ??= (args[2] as ToolSpec[]).find((spec) => spec.name === 'create_files');
      return turn({ toolCalls: [{ id: 'c', name: 'attempt_completion', input: { success: true, summary: 'done' } }] });
    });
    const runner = new SubagentRunner(makeParent(), { id: 'freerouter', model: 'test', apiKey: '' }, 'demo');
    await runner.spawn({ role: 'implementer', task: 'write it', ownedFiles: ['a.js'] });
    const items = (createFiles?.inputSchema as { properties: { files: { items: { properties: Record<string, unknown> } } } }).properties.files.items;
    expect('content' in items.properties).toBe(false);
  });
});

describe('spawn_subagent for an implementer', () => {
  const call = (input: Record<string, unknown>) => ({ id: 's', name: 'spawn_subagent', input });

  it('needs files or a worktree, and passes the files on as the ones it owns', async () => {
    const requests: unknown[] = [];
    const ctx = { ...makeParent(), spawnSubagent: async (request: unknown) => { requests.push(request); return { role: 'implementer', summary: 'ok', success: true, toolCalls: 1 }; } } as CodeAgentContext;
    const refused = await spawnSubagentTool({} as never, call({ role: 'implementer', task: 'write a.js' }), ctx);
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/implementer needs files/);
    const ran = await spawnSubagentTool({} as never, call({ role: 'implementer', task: 'write a.js', files: ['a.js'] }), ctx);
    expect(ran.isError).toBe(false);
    expect(requests).toEqual([expect.objectContaining({ role: 'implementer', ownedFiles: ['a.js'] })]);
  });
});
