import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { withoutExactRepeats, withoutRepeats } from '../repeatedReply';
import { LONG_WRITE_END, LONG_WRITE_START } from '../tools/editTools';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Replies in the kept benchmark traces talked for thousands of characters before one small tool call: two hours between them.

const script: Array<(signal: AbortSignal) => AsyncIterable<ChatWithToolsStreamEvent>> = [];
const seen: ChatMessage[][] = [];
const choices: Array<string | undefined> = [];
vi.mock('@/lib/agent/providers', () => ({
  chatTurnWithTools: vi.fn(),
  chatTurnWithToolsStream: (_session: unknown, messages: ChatMessage[], _tools: unknown, options: { signal: AbortSignal; toolChoice?: string }) => {
    choices.push(options.toolChoice);
    seen.push(messages.map((message) => ({ ...message })));
    return script.shift()!(options.signal);
  },
}));

let tmpDir: string;
beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-talk-'));
  script.length = 0;
  seen.length = 0;
  choices.length = 0;
});
afterEach(() => rm(tmpDir, { recursive: true, force: true }));

function makeContext(events: string[] = []): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-talk',
    projectId: 'proj',
    sessionId: 'sess',
    autonomy: 'auto_safe_tools',
    emit: () => undefined,
    emitRuntime: async (type: string) => { events.push(type); },
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

const final = (partial: Partial<AssistantTurn>): ChatWithToolsStreamEvent => ({ type: 'final', turn: { text: '', toolCalls: [], stopReason: 'tool_use', ...partial } });
const done = final({ toolCalls: [{ id: 'd', name: 'attempt_completion', input: { success: false, summary: 'Stopping here.' } }] });
let sent = 0;
/** 1,000 characters that never repeat: one letter over and over is a reply that is stuck, not one that talks. */
const prose = (from: number) => Array.from({ length: 200 }, (_, i) => (from * 7 + i * i * 31 + 1_000).toString(36).padStart(4, 'k').slice(-4)).join(' ').padEnd(1_000, '.');
const talk = (chars: number, end?: ChatWithToolsStreamEvent) => async function* (signal: AbortSignal): AsyncIterable<ChatWithToolsStreamEvent> {
  for (sent = 0; sent < chars; sent += 1_000) {
    if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    yield { type: 'text_delta', delta: prose(sent) };
  }
  yield end ?? done;
};
const run = async (requireCompletionCall = true) => {
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: fix it');
  return loop.run(makeContext(), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), evidenceGate: false, requireCompletionCall });
};

it('stops a reply that only talks, keeps what it said, and asks for the next action', async () => {
  script.push(talk(60_000), talk(0));
  expect((await run()).summary).toContain('Stopping here.');
  expect(sent).toBeLessThan(9_000);
  expect(seen[1]!.at(-2)!.content.length).toBeGreaterThan(6_000);
  expect(seen[1]!.at(-1)!.content).toMatch(/stopped at 6,000 characters/);
});

it('lets the third long reply in a row finish, and never stops one that may answer in words', async () => {
  script.push(talk(60_000), talk(60_000), talk(60_000));
  await run();
  expect(sent).toBe(60_000);
  script.push(talk(60_000, final({ text: 'x'.repeat(60_000), stopReason: 'end_turn' })));
  await run(false);
  expect(sent).toBe(60_000);
});

it('stops a file that copies the same line, keeps one copy, and asks to continue', async () => {
  script.push(
    async function* () {
      yield final({ toolCalls: [{ id: 'c', name: 'create_files', input: { files: [{ path: 'a.js', content: 'const start = 1;\n', reason: 'start', more: true }] } }] });
    },
    async function* () {
      yield { type: 'text_delta', delta: `${LONG_WRITE_START}\n${'const line = 1;\n'.repeat(40)}` };
      yield done;
    },
    async function* () {
      yield { type: 'text_delta', delta: `${LONG_WRITE_END}\n` };
      yield final({ text: `${LONG_WRITE_END}\n`, stopReason: 'end_turn' });
    },
    async function* () {
      yield done;
    },
  );
  await run();
  const file = await readFile(path.join(tmpDir, 'a.js'), 'utf8');
  expect(file.trimEnd()).toBe('const start = 1;\nconst line = 1;');
  expect(file.split('const line = 1;').length - 1).toBeLessThan(30);
  expect(seen.some((messages) => messages.some((message) => /repeated the same lines/.test(message.content)))).toBe(true);
});

it('never stops a file written out as plain text', async () => {
  script.push(async function* () {
    yield { type: 'text_delta', delta: 'Let me write the test file.\n\n@@FILE_TEXT@@\n' };
    yield* talk(20_000)(new AbortController().signal);
  });
  await run();
  expect(sent).toBe(20_000);
});

const stuck = (end?: ChatWithToolsStreamEvent) => async function* (): AsyncIterable<ChatWithToolsStreamEvent> {
  yield { type: 'text_delta', delta: 'Typecheck passes.\n\n' };
  for (sent = 0; sent < 5_000; sent += 1) yield { type: 'text_delta', delta: 'Let me run lint:\n\n\n' };
  yield end ?? done;
};

it('stops a reply that only repeats itself every time, keeps one copy, and requires a tool call next (re-bench proof-dls-2)', async () => {
  script.push(stuck(), stuck(), stuck(), stuck(), talk(0));
  await run();
  expect(sent).toBe(0);
  expect(seen).toHaveLength(5);
  expect(seen[4]!.at(-2)!.content).toBe('Typecheck passes.\n\nLet me run lint:');
  expect(seen[4]!.at(-1)!.content).toMatch(/repeated the same lines/);
  expect(choices).toEqual(['auto', 'required', 'required', 'required', 'required']);
});

it('gives the tools back when a reply repeats itself where a file was expected', async () => {
  script.push(async function* () { yield final({ text: 'cut', stopReason: 'max_tokens' }); }, stuck(), talk(0));
  await run();
  expect(seen[2]!.at(-1)!.content).toMatch(/repeated the same lines/);
  expect(choices[2]).toBe('required');
});

it('stops a file written over and over, and one line that runs on, but not real data', () => {
  const file = Array.from({ length: 134 }, (_, i) => `const row${i} = load(${i});\n`).join('');
  expect(withoutExactRepeats(file.repeat(3))?.trimEnd()).toBe(file.trimEnd());
  expect(withoutExactRepeats(file.repeat(2))).toBeUndefined();
  const piece = "{ id: 'topic', title: 'The same topic again' }, ";
  const start = 'export const topics = [';
  expect(withoutExactRepeats(start + piece.repeat(40))?.length).toBeLessThan(start.length + piece.length * 2);
  expect(withoutExactRepeats(`const zeros = [${'0, '.repeat(1_500)}`)).toBeUndefined();
  expect(withoutExactRepeats(`${start}${Array.from({ length: 200 }, (_, i) => `{ id: ${i}, title: 'The same topic again' }, `).join('')}`)).toBeUndefined();
});

it('knows a repeat from a list, a table or a file', () => {
  expect(withoutRepeats(Array.from({ length: 60 }, (_, i) => `- item ${i}\n`).join(''))).toBeUndefined();
  expect(withoutRepeats('}\n'.repeat(20))).toBeUndefined();
  expect(withoutRepeats('intro\n' + 'a\nb\n'.repeat(30))).toBe('intro\na\nb');
});

// Fretboard mission, 26 December: file-writing helpers talked to the limit three times running, and each reply was thrown away.
it('makes a helper that talked to its limit act next, and keeps what it worked out', async () => {
  script.push(async function* () { yield final({ text: 'y'.repeat(18_000), stopReason: 'max_tokens' }); }, talk(0));
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: write it');
  await loop.run({ ...makeContext(), isSubagent: true } as CodeAgentContext, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), evidenceGate: false });
  expect(choices).toEqual(['auto', 'required']);
  expect(seen[1]!.at(-2)!.content).toHaveLength(18_000);
  expect(seen[1]!.at(-1)!.content).toMatch(/act on it now/);
});

// Wallpaper run, 26 December: sixteen replies in a row announced an edit and made none, each answered with the same 6,000 characters.
it('shows a failed check once, requires a call after each reply without one, and does not go on for ever', async () => {
  const words = () => async function* () { yield final({ text: 'I will fix it now.', stopReason: 'end_turn' }); };
  script.push(...Array.from({ length: 12 }, words));
  const ctx = makeContext();
  ctx.recoverableFailures = new Map([['npm test', { tool: 'run_command', command: 'npm test', output: 'FAIL a.test.ts', at: 1 }]]);
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: fix it');
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(50, 50), evidenceGate: false, requireCompletionCall: true });
  expect(result.success).toBe(false);
  const notes = seen.at(-1)!.filter((message) => message.role === 'user').map((message) => message.content);
  expect(notes.filter((note) => note.includes('FAIL a.test.ts'))).toHaveLength(1);
  expect(choices.slice(1).every((choice) => choice === 'required')).toBe(true);
  expect(seen.length).toBeLessThan(12);
});

it('starts again from the brief when asked to, without the attempts before it', async () => {
  const words = (text: string) => async function* () { yield final({ text, stopReason: 'end_turn' }); };
  script.push(...Array.from({ length: 6 }, (_, index) => words(`Attempt ${index}: I moved the cursor.`)), talk(0));
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: fix the round trip');
  const options = { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(50, 50), evidenceGate: false, requireCompletionCall: true, task: 'fix the round trip' } as never;
  await loop.run(makeContext(), options);
  await loop.continueWith('Again.', makeContext(), options);
  loop.startAfresh();
  await loop.continueWith('P15 still fails.', makeContext(), options);
  const last = seen.at(-1)!;
  expect(last.at(-1)!.content).toBe('P15 still fails.');
  expect(JSON.stringify(last)).toContain('Task: fix the round trip');
  expect(last.map((message) => message.content).join('\n')).not.toMatch(/Attempt \d/);
});

it("shows a helper's words as a line that changes now and then, not one saved line for every token", async () => {
  const words = async function* (): AsyncIterable<ChatWithToolsStreamEvent> {
    for (let i = 0; i < 500; i += 1) yield { type: 'text_delta', delta: `Checking case ${i} now. ` };
    yield done;
  };
  script.push(words);
  const lines: string[] = [];
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: test it');
  const context = { ...makeContext(), isSubagent: true, emit: (event: { type: string; status?: { id: string } }) => { if (event.status?.id.endsWith('model:text')) lines.push(event.status.id); } } as unknown as CodeAgentContext;
  await loop.run(context, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), evidenceGate: false });
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.length).toBeLessThan(5);
});

it("streams a helper's words as chat text, the same way the main session does", async () => {
  const words = async function* (): AsyncIterable<ChatWithToolsStreamEvent> {
    yield { type: 'text_delta', delta: 'Reading the README.' };
    yield done;
  };
  script.push(words);
  const deltas: string[] = [];
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: test it');
  const context = { ...makeContext(), isSubagent: true, emit: (event: { type: string; delta?: string }) => { if (event.type === 'text_delta' && event.delta) deltas.push(event.delta); } } as unknown as CodeAgentContext;
  await loop.run(context, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), evidenceGate: false });
  expect(deltas.join('')).toContain('Reading the README.');
});
