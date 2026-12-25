// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { setLiveTurnForTests, type ChatMessage, type ChatWithToolsStreamEvent, type ProviderSession } from '@/lib/agent/providers';
import {
  acquireSideSlot,
  buildSideMessages,
  buildSideSnapshot,
  SIDE_HISTORY_TURNS,
  SIDE_MAX_IN_FLIGHT_PER_RUN,
  SIDE_SYSTEM_PROMPT,
  streamSideAnswer,
} from '@/lib/code-space/runtime/sideQuestion';
import { getLiveRunThread, registerLiveRunThread, unregisterLiveRunThread } from '@/lib/code-space/runtime/liveRunThreads';

afterEach(() => setLiveTurnForTests(null));

const session: ProviderSession = { id: 'openai', model: 'test-model', apiKey: 'k' };

function runThread(): ChatMessage[] {
  return [
    { role: 'system', content: 'THE RUN CONTRACT, which the snapshot must not repeat' },
    { role: 'user', content: 'Add a retry to the upload client' },
    {
      role: 'assistant',
      content: 'Reading the client first.',
      toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'src/upload.ts' } }],
    },
    { role: 'tool', content: '', toolResults: [{ toolCallId: 'c1', content: 'export function upload() {}' }] },
    { role: 'assistant', content: 'Added retry to upload().' },
  ];
}

describe('buildSideSnapshot', () => {
  it('renders what the person said, what the agent said and called, and what the tools returned', () => {
    const snapshot = buildSideSnapshot(runThread(), 100_000);
    expect(snapshot.text).toContain('User: Add a retry to the upload client');
    expect(snapshot.text).toContain('Agent called read_file({"path":"src/upload.ts"})');
    expect(snapshot.text).toContain('Result: export function upload() {}');
    expect(snapshot.text).toContain('Agent: Added retry to upload().');
    expect(snapshot.omittedMessages).toBe(0);
    expect(snapshot.clipped).toBe(false);
  });

  it('leaves out the system contract', () => {
    expect(buildSideSnapshot(runThread(), 100_000).text).not.toContain('THE RUN CONTRACT');
  });

  it('clips a long tool result to fit the budget and does not change the run’s own messages', () => {
    const messages = runThread();
    messages[3]!.toolResults![0]!.content = 'z'.repeat(200_000);
    const before = JSON.stringify(messages);
    const snapshot = buildSideSnapshot(messages, 5_000);
    expect(snapshot.clipped).toBe(true);
    expect(snapshot.text.length).toBeLessThan(5_000 * 4 + 2_000);
    expect(JSON.stringify(messages)).toBe(before);
  });

  it('drops the oldest messages and says how many when even clipped text does not fit', () => {
    const messages: ChatMessage[] = Array.from({ length: 30 }, (_, index) => ({ role: 'user' as const, content: `turn ${index} ${'w'.repeat(4_000)}` }));
    const snapshot = buildSideSnapshot(messages, 3_000);
    expect(snapshot.omittedMessages).toBeGreaterThan(0);
    expect(snapshot.text).toContain('turn 29');
    expect(snapshot.text).not.toContain('turn 0 ');
  });
});

describe('buildSideMessages', () => {
  it('sends no tools in spirit and in words: the system prompt says the model has none', () => {
    const messages = buildSideMessages({ snapshot: { text: 'User: hi', omittedMessages: 0, clipped: false }, history: [], question: 'What happened?' });
    expect(messages[0]).toEqual({ role: 'system', content: SIDE_SYSTEM_PROMPT });
    expect(SIDE_SYSTEM_PROMPT).toContain('You have no tools');
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'Side question: What happened?' });
  });

  it('puts the snapshot in its own labelled block and says how many older messages were left out', () => {
    const messages = buildSideMessages({ snapshot: { text: 'User: hi', omittedMessages: 7, clipped: false }, history: [], question: 'Q' });
    const snapshotMessage = messages[1]!.content;
    expect(snapshotMessage).toContain('<<<RUN SNAPSHOT');
    expect(snapshotMessage).toContain('7 earlier messages were left out');
    expect(snapshotMessage).toContain('User: hi');
  });

  it('keeps only the last few side turns and clips their answers', () => {
    const history = Array.from({ length: 6 }, (_, index) => ({ question: `q${index}`, answer: index === 5 ? 'a'.repeat(9_000) : `a${index}` }));
    const messages = buildSideMessages({ snapshot: { text: '', omittedMessages: 0, clipped: false }, history, question: 'now' });
    const text = messages.map((message) => message.content).join('\n');
    expect(SIDE_HISTORY_TURNS).toBe(4);
    expect(text).not.toContain('Side question: q1');
    expect(text).toContain('Side question: q2');
    expect(text).toContain('Side question: q5');
    expect(text).toContain('…');
    expect(text.length).toBeLessThan(2_000 + 4_000 + 500);
  });
});

describe('side answer slots', () => {
  it('allows a few answers at once for one run, refuses the next, and frees a slot when released', () => {
    const releases = Array.from({ length: SIDE_MAX_IN_FLIGHT_PER_RUN }, () => acquireSideSlot('run:slots'));
    expect(releases.every((release) => typeof release === 'function')).toBe(true);
    expect(acquireSideSlot('run:slots')).toBeNull();
    // Another run has its own slots.
    expect(acquireSideSlot('run:other')).not.toBeNull();
    releases[0]!();
    releases[0]!(); // a second release of the same slot changes nothing
    expect(typeof acquireSideSlot('run:slots')).toBe('function');
  });
});

describe('streamSideAnswer', () => {
  it('streams the answer as it arrives, with no tools offered, and leaves the run’s messages alone', async () => {
    const seen: Array<{ tools: unknown[]; toolChoice?: string }> = [];
    setLiveTurnForTests(async function* (_session, _messages, tools, opts): AsyncGenerator<ChatWithToolsStreamEvent> {
      seen.push({ tools, toolChoice: opts.toolChoice });
      yield { type: 'text_delta', delta: 'The client ' };
      yield { type: 'text_delta', delta: 'retries twice.' };
      yield { type: 'final', turn: { text: 'The client retries twice.', toolCalls: [], stopReason: 'end_turn' } as never };
    });
    const run = runThread();
    const before = JSON.stringify(run);
    const deltas: string[] = [];
    const answer = await streamSideAnswer({ session, messages: [{ role: 'user', content: 'Q' }], onDelta: (delta) => deltas.push(delta) });
    expect(answer).toBe('The client retries twice.');
    expect(deltas).toEqual(['The client ', 'retries twice.']);
    expect(seen).toEqual([{ tools: [], toolChoice: 'none' }]);
    expect(JSON.stringify(run)).toBe(before);
  });

  it('sends a provider that cannot stream as one delta', async () => {
    setLiveTurnForTests(async function* (): AsyncGenerator<ChatWithToolsStreamEvent> {
      yield { type: 'final', turn: { text: 'Whole answer.', toolCalls: [], stopReason: 'end_turn' } as never };
    });
    const deltas: string[] = [];
    expect(await streamSideAnswer({ session, messages: [], onDelta: (delta) => deltas.push(delta) })).toBe('Whole answer.');
    expect(deltas).toEqual(['Whole answer.']);
  });

  it('stops when its signal is aborted, so a closed page ends the model call', async () => {
    setLiveTurnForTests(async function* (_session, _messages, _tools, opts): AsyncGenerator<ChatWithToolsStreamEvent> {
      yield { type: 'text_delta', delta: 'part' };
      // A real provider stops reading once its signal aborts; the fake does the same, so the test cannot hang.
      if (opts.signal?.aborted) {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }
      throw new Error('the signal was not aborted');
    });
    const controller = new AbortController();
    const pending = streamSideAnswer({ session, messages: [], signal: controller.signal, onDelta: () => controller.abort() });
    await expect(pending).rejects.toThrow('aborted');
  });
});

describe('live run registry', () => {
  it('holds a run only while it runs, and removing one run leaves the others', () => {
    const entry = (runId: string) => ({
      runId,
      sessionId: 's',
      root: '/tmp/x',
      providerId: 'openai' as const,
      model: 'm',
      apiKey: 'k',
      exportThread: () => [] as ChatMessage[],
    });
    registerLiveRunThread(entry('run:a'));
    registerLiveRunThread(entry('run:b'));
    unregisterLiveRunThread('run:a');
    expect(getLiveRunThread('run:a')).toBeUndefined();
    expect(getLiveRunThread('run:b')).toBeDefined();
    unregisterLiveRunThread('run:b');
    expect(getLiveRunThread('run:b')).toBeUndefined();
  });
});
