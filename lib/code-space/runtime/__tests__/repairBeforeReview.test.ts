import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      yield { type: 'final', turn: await chatTurnWithTools(...args) };
    },
  };
});

let root = '';
afterEach(() => rm(root, { recursive: true, force: true }));

// 27 Dec 2026: the run's own tests failed, and three reviewers studied the broken code for five minutes before its author was told.
it('has a failing check repaired before anyone reviews the change', async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-repair-first-'));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { typecheck: 'node -e "process.exit(0)"', test: 'node check.cjs' } }));
  await writeFile(path.join(root, 'check.cjs'), "const text = require('fs').readFileSync('table.js', 'utf8');\nif (!text.includes('answer = 3')) { console.log('answer is wrong'); process.exit(1); }\n");
  await writeFile(path.join(root, 'table.js'), 'export const answer = 3;\n');
  const table = (answer: number) => `export const answer = ${answer};\n${Array.from({ length: 400 }, (_, index) => `export const row${index} = ${index};`).join('\n')}\n`;
  const call = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `c${++calls}`, name, input }] });
  const done = () => call('attempt_completion', { success: true, completedOriginalRequest: true, summary: 'Rows added.' });
  let calls = 0;
  let reviewed = '';
  const author = [
    () => call('declare_work', { kind: 'other' }),
    () => call('read_file', { path: 'table.js' }),
    () => call('edit_file', { edits: [{ path: 'table.js', search: 'export const answer = 3;\n', replace: table(1), reason: 'Add the rows.' }] }),
    () => call('run_command', { command: 'npm', args: ['run', 'typecheck'], reason: 'Check.' }),
    done,
    () => call('edit_file', { edits: [{ path: 'table.js', search: 'answer = 1;', replace: 'answer = 3;', reason: 'Put the answer back.' }] }),
  ];
  vi.mocked(chatTurnWithTools).mockImplementation(async (...args: unknown[]) => {
    const names = ((args[2] as Array<{ name: string }> | undefined) ?? []).map((tool) => tool.name);
    if (names.includes('points_to_check')) return call('points_to_check', { points: [] });
    if (names.includes('record_verdict')) {
      reviewed ||= await readFile(path.join(root, 'table.js'), 'utf8');
      return call('record_verdict', { verdict: 'pass', concern: '' });
    }
    return (author.shift() ?? done)();
  });
  await new AgentRuntime().run(
    { sessionId: 'repair-first', projectRoot: root, projectName: 'demo', messages: [{ role: 'user', content: 'Add 400 rows to table.js.' }], mode: 'code', model: 'test', providerId: 'openai', apiKey: 'test-key', openTabs: [], attachments: [], autonomy: 'full_access_local' },
    () => {},
  );
  expect(reviewed).toContain('answer = 3');
}, 60_000);
