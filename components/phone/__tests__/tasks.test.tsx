import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandSheet } from '../CommandSheet';
import { TasksRow, TasksSheet, type TaskItem } from '../Tasks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const task = (change: Partial<TaskItem> = {}): TaskItem => ({ id: 'command:abc', kind: 'command', title: 'npm test', startedAt: Date.now() - 120_000, canStop: true, ...change });

describe('helpers and commands at work, and the phone’s commands', () => {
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

  it('a loop asks for what to repeat, then sends the same request the Mac would', async () => {
    act(() => root.render(<CommandSheet run={{ runId: 'r', project: 'p', title: 't' } as never} live usage="Usage: 1 turn" onClose={() => {}} onChanges={() => {}} onSaid={() => {}} />));
    await act(async () => (button('Loop') as HTMLButtonElement).click());
    expect((button('Start repeating') as HTMLButtonElement).disabled).toBe(true);
    const box = host.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'check the deploy');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => (button('Start repeating') as HTMLButtonElement).click());
    await act(async () => undefined);
    expect(bodies).toEqual([expect.objectContaining({ do: 'say', runId: 'r' })]);
    expect(String(bodies[0]!.text)).toMatch(/^check the deploy\n\n\(Do this again at a pace that fits it/);
  });

  it('Usage shows the run’s usage line without sending anything', async () => {
    act(() => root.render(<CommandSheet run={{ runId: 'r', project: 'p', title: 't' } as never} live usage="Usage: 1 turn" onClose={() => {}} onChanges={() => {}} onSaid={() => {}} />));
    await act(async () => (button('Usage') as HTMLButtonElement).click());
    expect(document.body.textContent).toContain('Usage: 1 turn');
    expect(bodies).toEqual([]);
  });
});
