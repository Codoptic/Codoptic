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
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, said: 'Stopped.' });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.trim().startsWith(label)) ?? null;

  it('shows the row only while something is at work', () => {
    act(() => root.render(<TasksRow count={0} onOpen={() => {}} />));
    expect(host.textContent).toBe('');
    act(() => root.render(<TasksRow count={2} onOpen={() => {}} />));
    expect(host.textContent).toContain('2 helpers or commands at work');
  });

  it('Stop stops that one task, by its own name', async () => {
    act(() => root.render(<TasksSheet runId="r" tasks={[task(), task({ id: 'helper:r/h1', kind: 'helper', title: 'Check the schema', canStop: true })]} live onClose={() => {}} onSaid={() => {}} reload={() => {}} />));
    expect(document.body.textContent).toContain('Command. Working, started 2 min ago');
    await act(async () => (button('Stop') as HTMLButtonElement).click());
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
    await act(async () => (button('Send') as HTMLButtonElement).click());
    expect(bodies).toEqual([expect.objectContaining({ do: 'task_note', task: 'helper:1', text: 'skip the tests folder' })]);
  });
});
