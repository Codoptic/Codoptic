import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TasksRow, TasksSheet, type TaskItem } from '../Tasks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const task = (change: Partial<TaskItem> = {}): TaskItem => ({ id: 'command:abc', kind: 'command', title: 'npm test', startedAt: Date.now() - 120_000, canStop: true, ...change });

describe('helpers and commands at work', () => {
  let root: Root;
  let host: HTMLDivElement;
  let bodies: Array<Record<string, unknown>>;
  beforeEach(() => {
    bodies = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        if (String(url).includes('task=')) return Response.json({ text: 'Read the schema', steps: [{ kind: 'said', text: 'Still reading the README.' }, { kind: 'did', text: 'Read README.md', detail: '# Codoptic' }] });
        return Response.json({ running: [] });
      }
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, said: 'Stopped.' });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const named = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  it('shows the row only while something is at work', () => {
    act(() => root.render(<TasksRow count={0} onOpen={() => {}} />));
    expect(host.textContent).toBe('');
    act(() => root.render(<TasksRow count={2} onOpen={() => {}} />));
    expect(host.textContent).toContain('2 helpers or commands at work');
  });

  it('keeps a finished helper on the list so its conversation can still be opened', async () => {
    act(() => root.render(<TasksRow count={0} finished={1} onOpen={() => {}} />));
    expect(host.textContent).toContain('1 finished helper or command');
    act(() => root.render(<TasksSheet runId="r" tasks={[]} finished={[task({ id: 'helper:1', kind: 'helper', title: 'Reader', canStop: false })]} live={false} onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    expect(document.body.textContent).toContain('Finished 1');
    await act(async () => { [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Reader'))!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.body.textContent).toContain('Still reading the README.');
  });

  it('Stop stops that one task, by its own name', async () => {
    act(() => root.render(<TasksSheet runId="r" tasks={[task(), task({ id: 'helper:r/h1', kind: 'helper', title: 'Check the schema', canStop: true })]} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    expect(document.body.textContent).toContain('Command. Working, started 2 min ago');
    await act(async () => named('Stop: npm test')!.click());
    await act(async () => undefined);
    expect(bodies).toEqual([expect.objectContaining({ do: 'task_stop', runId: 'r', task: 'command:abc' })]);
  });

  it('sends a helper a note, and offers none for a command', async () => {
    const tasks = [task({ id: 'helper:1', kind: 'helper', title: 'Reader' }), task()];
    act(() => root.render(<TasksSheet runId="r" tasks={tasks} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    expect(document.querySelectorAll('button[aria-label^="Tell "]')).toHaveLength(1);
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label^="Tell "]')!.click());
    const box = document.querySelector<HTMLInputElement>('input')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'skip the tests folder'); box.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => named('Send the note')!.click());
    expect(bodies).toEqual([expect.objectContaining({ do: 'task_note', task: 'helper:1', text: 'skip the tests folder' })]);
  });

  it('opens a helper as a conversation, with what it said as chat', async () => {
    act(() => root.render(<TasksSheet runId="r" tasks={[task({ id: 'helper:1', kind: 'helper', title: 'Reader' })]} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    await act(async () => { [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Reader'))!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.body.textContent).toContain('Still reading the README.');
    expect(document.body.textContent).toContain('Read README.md');
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('task=helper%3A1') || String(call[0]).includes('task=helper:1'))).toBe(true);
  });

  it('renders what a helper was asked as markdown', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('task=')) return Response.json({ text: 'Check **the login**', steps: [{ kind: 'said', text: 'Still reading the README.' }] });
      return Response.json({ running: [] });
    }));
    act(() => root.render(<TasksSheet runId="r" tasks={[task({ id: 'helper:1', kind: 'helper', title: 'Reader' })]} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    await act(async () => { [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Reader'))!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.body.querySelector('strong')?.textContent).toBe('the login');
    expect(document.body.textContent).not.toContain('**the login**');
  });

  it('says a working helper is taking a while after 45 seconds with no new words', async () => {
    vi.useFakeTimers();
    try {
      act(() => root.render(<TasksSheet runId="r" tasks={[task({ id: 'helper:1', kind: 'helper', title: 'Reader' })]} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
      await act(async () => { [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Reader'))!.click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(document.body.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(document.body.textContent).toContain('The model is taking a while');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a team as its card on the phone: members once, their lines, and Stop team for this team only', async () => {
    const team = {
      title: 'Fix the parser', reason: '', startedAt: Date.now() - 60_000, working: 1, unread: 2, stoppable: 1,
      members: [
        { id: 'helper:r/h1', helperId: 'h1', role: 'Tokenizer', state: 'running' as const, doing: 'Edited tokenizer.ts', items: [], unread: 2, canMessage: true, canStop: true },
        { id: 'helper:r/h2', helperId: 'h2', role: 'Docs', state: 'cut_off' as const, outcome: 'Stopped by a restart', items: [], unread: 0, canMessage: false, canStop: false },
      ],
    };
    act(() => root.render(<TasksSheet runId="r" tasks={[task({ id: 'helper:r/h1', kind: 'helper', title: 'Write the tokenizer' }), task()]} team={team} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    const text = document.body.textContent ?? '';
    expect(text).toContain('2 helpers, 1 working · 2 unread messages');
    expect(text).toContain('Edited tokenizer.ts');
    expect(text.split('Write the tokenizer').length - 1).toBe(1);
    expect(named('Stop team')).not.toBeNull();
    await act(async () => named('Stop team')!.click());
    await act(async () => { [...document.querySelectorAll('button')].find((node) => node.textContent?.includes('Stop the team'))!.click(); });
    await act(async () => undefined);
    expect(bodies).toEqual([expect.objectContaining({ do: 'task_stop', runId: 'r', task: 'helper:r/h1' })]);
  });
});
