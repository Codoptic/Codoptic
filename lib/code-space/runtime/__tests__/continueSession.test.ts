// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { loadSessionThread } from '../sessionThreadStore';

// A conversation that spans several requests, each holding one new message, the way `codoptic exec --session`
// and the editor (ACP) send them. The second model call must carry the first prompt and its answer.
const SESSION = 'continue-falcon';
let project: string;
let state: string;
let savedState: string | undefined;
let savedThreads: string | undefined;
let queue: AssistantTurn[] = [];
let seen: { role: string; content: string }[][] = [];

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

/** One answer: declare the work, then complete with the answer text. */
function answer(text: string): AssistantTurn[] {
  return [
    turn({ toolCalls: [{ id: `declare-${text.length}`, name: 'declare_work', input: { kind: 'other' } }] }),
    turn({
      text,
      stopReason: 'end_turn',
      toolCalls: [{ id: `done-${text.length}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: text } }],
    }),
  ];
}

function scripted(): void {
  setLiveTurnForTests(async function* (_session, messages: ChatMessage[]) {
    seen.push(messages.map((message) => ({ role: message.role, content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) })));
    const next = queue.shift();
    if (!next) throw new Error('scripted turns exhausted');
    if (next.text) yield { type: 'text_delta', delta: next.text };
    yield { type: 'final', turn: next };
  });
}

function request(content: string, continuesSession: boolean) {
  return {
    sessionId: SESSION,
    projectRoot: project,
    projectName: 'falcon',
    messages: [{ role: 'user' as const, content }],
    mode: 'code' as const,
    model: 'test',
    providerId: 'openai' as const,
    apiKey: 'test-key',
    openTabs: [],
    toolBudget: 20,
    autonomy: 'auto_safe_tools' as const,
    attachments: [],
    continuesSession,
  };
}

beforeEach(async () => {
  project = await mkdtemp(path.join(process.cwd(), '.tmp-continue-'));
  await mkdir(project, { recursive: true });
  await writeFile(path.join(project, 'README.md'), '# falcon\n', 'utf8');
  state = await mkdtemp(path.join(os.tmpdir(), 'continue-state-'));
  savedState = process.env.CODOPTIC_STATE_DIR;
  savedThreads = process.env.CODE_SPACE_SESSION_THREAD_DIR;
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(state, 'threads');
  queue = [];
  seen = [];
  scripted();
});

afterEach(async () => {
  setLiveTurnForTests(null);
  vi.restoreAllMocks();
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedState;
  if (savedThreads === undefined) delete process.env.CODE_SPACE_SESSION_THREAD_DIR; else process.env.CODE_SPACE_SESSION_THREAD_DIR = savedThreads;
  await rm(project, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

describe('a terminal or editor conversation that sends one message per request', () => {
  it('the second prompt carries the first prompt and its answer', async () => {
    queue = [...answer('Noted: the module is called Falcon.'), ...answer('It is called Falcon.')];
    await new AgentRuntime().run(request('the module is called Falcon', true), () => {});
    await new AgentRuntime().run(request('what is it called?', true), () => {});

    const second = seen[seen.length - 1] ?? [];
    // The first prompt reaches the model inside the run's task wrapper, so it is matched by its start.
    expect(second.some((message) => message.role === 'user' && message.content.startsWith('Task: the module is called Falcon'))).toBe(true);
    expect(second.some((message) => message.role === 'assistant' && message.content === 'Noted: the module is called Falcon.')).toBe(true);
    expect(second.at(-1)?.content.startsWith('what is it called?')).toBe(true);
  });

  it('keeps the count in step, so a later rewind in the app still cuts the conversation', async () => {
    queue = [...answer('one'), ...answer('two'), ...answer('three')];
    const evs: unknown[] = []; await new AgentRuntime().run(request('first', true), (e) => { evs.push(e); }); console.log('DBG', JSON.stringify(evs).slice(-700));
    await new AgentRuntime().run(request('second', true), () => {});
    // The app then sends the conversation as it shows it, with two messages: a rewind past the third message.
    const thread = await loadSessionThread(SESSION, project);
    expect(thread?.userMessageCount).toBe(2);
  });

  it('mixes terminal prompts and an app turn, and an app rewind still cuts the conversation', async () => {
    queue = [...answer('ans alpha'), ...answer('ans beta'), ...answer('ans gamma'), ...answer('ans delta'), ...answer('ans edited')];
    const app = (messages: { role: 'user' | 'assistant'; content: string }[]) => ({ ...request('', false), messages });
    await new AgentRuntime().run(request('alpha', true), () => {});
    await new AgentRuntime().run(request('beta', true), () => {});
    expect((await loadSessionThread(SESSION, project))?.userMessageCount).toBe(2);

    // The app sends its whole conversation, three messages, which is no rewind: the saved count follows it.
    await new AgentRuntime().run(
      app([
        { role: 'user', content: 'alpha' },
        { role: 'assistant', content: 'ans alpha' },
        { role: 'user', content: 'beta' },
        { role: 'assistant', content: 'ans beta' },
        { role: 'user', content: 'gamma' },
      ]),
      () => {},
    );
    expect((await loadSessionThread(SESSION, project))?.userMessageCount).toBe(3);

    // Back in the terminal: it continues, so the count goes up by one.
    await new AgentRuntime().run(request('delta', true), () => {});
    expect((await loadSessionThread(SESSION, project))?.userMessageCount).toBe(4);

    // A real rewind in the app: it sends the conversation up to an edited second message, two messages, and the saved
    // conversation past that point is not carried into the model.
    await new AgentRuntime().run(
      app([
        { role: 'user', content: 'alpha' },
        { role: 'assistant', content: 'ans alpha' },
        { role: 'user', content: 'edited' },
      ]),
      () => {},
    );
    const rewound = seen[seen.length - 1] ?? [];
    expect(rewound.some((message) => message.content.includes('beta') || message.content.includes('delta'))).toBe(false);
  });

  it('an agent question is answered by the next message, which the model sees with the question', async () => {
    const question = 'Which module do you mean, Falcon or Kestrel?';
    queue = [...answer(question), ...answer('Falcon it is, then.')];
    await new AgentRuntime().run(request('rename the module', true), () => {});
    await new AgentRuntime().run(request('Falcon', true), () => {});

    const second = seen[seen.length - 1] ?? [];
    expect(second.some((message) => message.role === 'assistant' && message.content === question)).toBe(true);
    expect(second.at(-1)?.content.startsWith('Falcon')).toBe(true);
  });
});
