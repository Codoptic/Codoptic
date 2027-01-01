import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';

// Every mode sees the same earlier conversation of a session: what was asked and answered, in order (V4 point 1).
// The model's replies are fixed text, so each run ends at once and the next run's first model call shows what it was sent.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => false, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
const mocked = vi.mocked(chatTurnWithTools);

type Mode = 'ask' | 'plan' | 'code';

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR', 'OPENAI_API_KEY'] as const;
const saved = NAMES.map((name) => process.env[name]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-modeshare-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  mocked.mockReset();
});
afterEach(async () => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

// A reply with no tool call: every mode takes it as its answer and the run ends.
const reply = (text: string): AssistantTurn => ({ text, stopReason: 'end_turn', toolCalls: [] });

// One message in one mode. Terminal requests say they continue the session (continuesSession), as `codoptic exec` does.
const send = (mode: Mode, sessionId: string, text: string, continues: boolean, answer: string) => {
  mocked.mockReset();
  mocked.mockImplementation(async () => reply(answer));
  const events: AgentSSEEvent[] = [];
  return new AgentRuntime()
    .run({
      sessionId,
      projectRoot: root,
      projectName: 'p',
      messages: [{ role: 'user', content: text }],
      mode,
      model: 'test',
      providerId: 'openai',
      openTabs: [],
      toolBudget: 10,
      autonomy: 'suggest_only',
      attachments: [],
      continuesSession: continues,
    } as never, (event: AgentSSEEvent) => { events.push(event); })
    .then(() => ({ sent: JSON.parse(JSON.stringify(mocked.mock.calls[0]?.[1] ?? [])) as ChatMessage[] }));
};

const said = (messages: ChatMessage[]) => messages.map((message) => message.content).join('\n');

const pairs: Array<[Mode, Mode]> = [
  ['ask', 'ask'], ['ask', 'plan'], ['ask', 'code'],
  ['plan', 'ask'], ['plan', 'plan'], ['plan', 'code'],
  ['code', 'ask'], ['code', 'plan'], ['code', 'code'],
];

describe('every mode continues the session conversation', () => {
  it.each(pairs)('a %s turn is answered with the earlier %s turn in view', async (first, second) => {
    const sessionId = `s-${first}-${second}`;
    await send(first, sessionId, 'My cat is called Biscuit. Just say OK.', true, 'Reply ZQ41 only.');
    const { sent } = await send(second, sessionId, 'What is my cat called?', true, 'Biscuit.');
    expect(said(sent)).toContain('My cat is called Biscuit. Just say OK.');
    expect(said(sent)).toContain('Reply ZQ41 only.');
    expect(said(sent)).toContain('What is my cat called?');
  });

  it('three turns in a row keep their order in every mode', async () => {
    const sessionId = 's-order';
    await send('ask', sessionId, 'First: my dog is called Fern.', true, 'Noted Fern QX9.');
    await send('plan', sessionId, 'Second: my bird is called Kiwi.', true, 'Noted Kiwi QX8.');
    const { sent } = await send('ask', sessionId, 'Third: what are my pets called?', true, 'Fern and Kiwi.');
    const text = said(sent);
    expect(text.indexOf('First: my dog is called Fern.')).toBeGreaterThan(-1);
    expect(text.indexOf('Noted Fern QX9.')).toBeGreaterThan(text.indexOf('First: my dog'));
    expect(text.indexOf('Second: my bird is called Kiwi.')).toBeGreaterThan(text.indexOf('Noted Fern QX9.'));
    expect(text.indexOf('Noted Kiwi QX8.')).toBeGreaterThan(text.indexOf('Second: my bird'));
    expect(text.indexOf('Third: what are my pets called?')).toBeGreaterThan(text.indexOf('Noted Kiwi QX8.'));
  });

  it('a second session does not see the first one', async () => {
    await send('ask', 's-one', 'My cat is called Biscuit.', true, 'Reply ZQ41 only.');
    const { sent } = await send('ask', 's-two', 'What is my cat called?', true, 'I do not know.');
    expect(said(sent)).not.toContain('Biscuit');
  });
});
