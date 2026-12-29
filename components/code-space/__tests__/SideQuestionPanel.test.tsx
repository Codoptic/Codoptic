import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SideQuestionPanel } from '../SideQuestionPanel';

vi.mock('@/lib/state/store', () => ({
  useDiagramStore: {
    getState: () => ({ provider: { provider: 'openai', model: 'test-model', apiKey: 'test-key', endpoint: undefined } }),
  },
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const frames = (...events: unknown[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');

function streamResponse(body: string): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(<SideQuestionPanel runId="run-live" sessionId="session-1" projectRoot="/work/project" />);
  });
}

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

function buttonWith(text: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll('button')).find((button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === text);
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

async function ask(question: string) {
  const input = container!.querySelector('input[type="text"]') as HTMLInputElement;
  await act(async () => setInput(input, question));
  await act(async () => {
    container!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await flush();
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('SideQuestionPanel', () => {
  it('stays closed until opened, and says the answer is not part of the run', () => {
    render();
    expect(container!.querySelector('input')).toBeNull();
    act(() => buttonWith('Ask about this run').click());
    expect(container!.textContent).toContain('The run is not disturbed');
  });

  it('streams the answer into its own labelled panel, sending the run snapshot request to the side route', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      streamResponse(
        frames({ type: 'source', source: 'live', omittedMessages: 0 }, { type: 'delta', delta: 'It patched ' }, { type: 'delta', delta: 'the session check.' }, { type: 'done' }),
      ),
    );
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('What did it change?');
    expect(fetch).toHaveBeenCalledWith('/api/code-space/runs/run-live/side', expect.objectContaining({ method: 'POST' }));
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]!.body));
    expect(body).toMatchObject({ question: 'What did it change?', sessionId: 'session-1', projectRoot: '/work/project', providerId: 'openai', apiKey: 'test-key' });
    expect(container!.textContent).toContain('It patched the session check.');
  });

  it('sends the answer to the run through the steer queue, once', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(streamResponse(frames({ type: 'delta', delta: 'Only the cookie.' }, { type: 'done' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: { id: 'steer:1' } }), { status: 200 }));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('Why?');
    await act(async () => buttonWith('Send this to the run').click());
    await flush();
    const steer = vi.mocked(fetch).mock.calls[1]!;
    expect(steer[0]).toBe('/api/code-space/runs/run-live/steer');
    const sent = JSON.parse(String(steer[1]!.body));
    expect(sent.mode).toBe('queue');
    expect(sent.text).toContain('Question: Why?');
    expect(sent.text).toContain('Answer: Only the cookie.');
    expect(buttonWith('Sent to the run').getAttribute('aria-disabled')).toBe('true');
  });

  it('shows the reason when the run is no longer active and the note cannot be sent', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(streamResponse(frames({ type: 'delta', delta: 'Answer.' }, { type: 'done' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'This run is not active, so it cannot be steered.' }), { status: 404 }));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('Q');
    await act(async () => buttonWith('Send this to the run').click());
    await flush();
    expect(container!.querySelector('[role="alert"]')?.textContent).toBe('This run is not active, so it cannot be steered.');
    expect(buttonWith('Send this to the run')).toBeDefined();
  });

  it('shows a refused question with the server’s reason', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: 'This run already has side answers in progress. Wait for one to finish.' }), { status: 429 }));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('Q');
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain('already has side answers in progress');
  });

  it('stops an answer still arriving when the panel is closed', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementationOnce((_url, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('Still going?');
    expect(signal?.aborted).toBe(false);
    act(() => buttonWith('Ask about this run').click());
    expect(signal?.aborted).toBe(true);
  });

  it('starts a new session from an answer with one button, in the same project, and says so once it has started', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      streamResponse(frames({ type: 'source', source: 'live', omittedMessages: 0 }, { type: 'delta', delta: 'Two files changed.' }, { type: 'done' })),
    );
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ runId: 'run:new:1' }), { status: 201 }));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('What changed?');
    await act(async () => buttonWith('Start a new session from this').click());
    await flush();
    const call = vi.mocked(fetch).mock.calls[1]!;
    expect(call[0]).toBe('/api/code-space/runs/start');
    const body = JSON.parse(String(call[1]!.body));
    expect(body).toMatchObject({ projectRoot: '/work/project', mode: 'ask' });
    expect(body.prompt).toContain('Question: What changed?');
    expect(body.prompt).toContain('Answer: Two files changed.');
    expect(buttonWith('New session started').getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps the answer and says why when the new session cannot start', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      streamResponse(frames({ type: 'source', source: 'live', omittedMessages: 0 }, { type: 'delta', delta: 'Two files changed.' }, { type: 'done' })),
    );
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ error: 'The project is busy with another run.' }), { status: 409 }));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('What changed?');
    await act(async () => buttonWith('Start a new session from this').click());
    await flush();
    expect(container!.textContent).toContain('The project is busy with another run.');
    expect(container!.textContent).toContain('Two files changed.');
    expect(buttonWith('Start a new session from this').disabled).toBe(false);
  });

  it('keeps every side question on screen, not just the last few', async () => {
    for (let index = 1; index <= 7; index++) {
      vi.mocked(fetch).mockResolvedValueOnce(streamResponse(frames({ type: 'source', source: 'live', omittedMessages: 0 }, { type: 'delta', delta: `Answer ${index}.` }, { type: 'done' })));
    }
    render();
    act(() => buttonWith('Ask about this run').click());
    for (let index = 1; index <= 7; index++) await ask(`Question ${index}?`);
    for (let index = 1; index <= 7; index++) expect(container!.textContent).toContain(`Question ${index}?`);
  });

  it('renders a side answer as markdown while it is still arriving', async () => {
    const encoder = new TextEncoder();
    let push: ((chunk: string) => void) | undefined;
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) {
        push = (chunk) => controller.enqueue(encoder.encode(chunk));
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('What changed?');
    await act(async () => { push!(frames({ type: 'delta', delta: 'It patched **the session check**.' })); });
    await flush();
    expect(container!.querySelector('strong')?.textContent).toBe('the session check');
    expect(container!.textContent).not.toContain('**the session check**');
  });

  it('says a side answer is taking a while after 45 seconds with no new words', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    vi.useFakeTimers();
    try {
      render();
      act(() => buttonWith('Ask about this run').click());
      const input = container!.querySelector('input[type="text"]') as HTMLInputElement;
      await act(async () => setInput(input, 'Why is it quiet?'));
      await act(async () => {
        container!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(container!.textContent).toContain('Answering');
      expect(container!.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(container!.textContent).toContain('The model is taking a while');
      expect(buttonWith('Stop this side answer')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders a side question as markdown', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(streamResponse(frames({ type: 'delta', delta: 'Only the cookie.' }, { type: 'done' })));
    render();
    act(() => buttonWith('Ask about this run').click());
    await ask('Fix **the login**');
    expect(container!.querySelector('strong')?.textContent).toBe('the login');
    expect(container!.textContent).not.toContain('**the login**');
  });
});
