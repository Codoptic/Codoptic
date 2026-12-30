// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeSpaceMessage } from '@/lib/code-space/core';
import { useReplyMarks, type ReplyMarks } from '../useReplyMarks';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
function Probe({ messages, clearLocal, onMarks }: { messages: CodeSpaceMessage[]; clearLocal: (messageId: string) => void; onMarks: (marks: ReplyMarks) => void }) {
  const marks = useReplyMarks(messages, clearLocal);
  useEffect(() => onMarks(marks));
  return null;
}

/** The marks the probe reports after its last render. */
let seen: { marks?: ReplyMarks } = {};

const msg = (id: string, role: CodeSpaceMessage['role'], metadata?: CodeSpaceMessage['metadata']): CodeSpaceMessage =>
  ({ id, role, content: `${role} ${id}`, createdAt: 1, ...(metadata ? { metadata } : {}) }) as CodeSpaceMessage;

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  seen = {};
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('reply marks for a run, shared between the Mac and the phone', () => {
  it('shows the mark the run holds on its last reply, even when this Mac never saw it', async () => {
    const fetchMock = vi.fn(async () => Response.json({ feedback: { rating: 'bad', reason: 'Skipped tests', at: 9 } }));
    vi.stubGlobal('fetch', fetchMock);
    const messages = [msg('u1', 'user', { runId: 'run-1' }), msg('a1', 'assistant')];
    await act(async () => { root.render(<Probe messages={messages} clearLocal={vi.fn()} onMarks={(marks) => { seen.marks = marks; }} />); });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('/api/code-space/runs/run-1/feedback');
    expect(seen.marks!.serverMarked('a1')).toBe(true);
    expect(seen.marks!.markOf('a1')).toEqual({ rating: 'bad', reason: 'Skipped tests', at: 9 });
  });

  it('moves a mark saved only in this browser to the run, then drops the browser copy', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST'
      ? Response.json({ feedback: { rating: 'good', at: 10 } })
      : Response.json({ feedback: null })));
    vi.stubGlobal('fetch', fetchMock);
    const clearLocal = vi.fn();
    const messages = [msg('u1', 'user', { runId: 'run-1' }), msg('a1', 'assistant', { feedback: { rating: 'good', at: 2 } })];
    await act(async () => { root.render(<Probe messages={messages} clearLocal={clearLocal} onMarks={(marks) => { seen.marks = marks; }} />); });
    await flush();
    expect(fetchMock).toHaveBeenCalledWith('/api/code-space/runs/run-1/feedback', expect.objectContaining({ method: 'POST', body: JSON.stringify({ rating: 'good' }) }));
    expect(clearLocal).toHaveBeenCalledWith('a1');
    expect(seen.marks!.markOf('a1')).toEqual({ rating: 'good', at: 10 });
  });

  it('reads a run once, however often its messages change as a reply streams', async () => {
    const fetchMock = vi.fn(async () => Response.json({ feedback: null }));
    vi.stubGlobal('fetch', fetchMock);
    for (const words of ['a', 'a b', 'a b c']) {
      const messages = [msg('u1', 'user', { runId: 'run-1' }), { ...msg('a1', 'assistant'), content: words }];
      await act(async () => { root.render(<Probe messages={messages} clearLocal={vi.fn()} onMarks={(marks) => { seen.marks = marks; }} />); });
      await flush();
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('leaves a reply that is not the last of its run, and an old reply with no run, to the browser', async () => {
    const fetchMock = vi.fn(async () => Response.json({ feedback: null }));
    vi.stubGlobal('fetch', fetchMock);
    const messages = [msg('u1', 'user', { runId: 'run-1' }), msg('a1', 'assistant'), msg('a2', 'assistant'), msg('u0', 'user'), msg('a0', 'assistant')];
    await act(async () => { root.render(<Probe messages={messages} clearLocal={vi.fn()} onMarks={(marks) => { seen.marks = marks; }} />); });
    await flush();
    expect(seen.marks!.serverMarked('a1')).toBe(false);
    expect(seen.marks!.serverMarked('a0')).toBe(false);
    expect(seen.marks!.serverMarked('a2')).toBe(true);
  });
});
