import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskRow } from '@/lib/code-space/runtime/taskBoard';
import type { TeamCard } from '@/lib/code-space/runtime/team/teamCard';
import { clock, TasksPane } from '../TasksPane';
import type { Tasks } from '../useTasks';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

const row = (over: Partial<TaskRow>): TaskRow => ({ id: 'command:1', kind: 'command', title: 'npm run dev', state: 'running', startedAt: Date.now() - 65_000, canStop: true, ...over });
const board = (over: Partial<Tasks>): Tasks => ({ running: [], finished: [], error: null, refresh: async () => {}, read: async () => ({ text: 'ready on 3000' }), stop: vi.fn(async () => {}), message: vi.fn(async () => 'Sent.'), ...over });

async function show(tasks: Tasks, onOpenConversation = vi.fn()) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<TasksPane tasks={tasks} onOpenConversation={onOpenConversation} />));
}
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((node) => (node.getAttribute('aria-label') ?? node.textContent ?? '').includes(text))!;
const press = (text: string) => act(async () => button(text).click());

describe('TasksPane', () => {
  it('says how to start one when there is nothing', async () => {
    await show(board({}));
    expect(container.textContent).toContain('/subtask');
  });

  it('counts what runs, opens a command on its output and stops that one', async () => {
    const tasks = board({ running: [row({})], finished: [row({ id: 'command:2', title: 'npm test', state: 'failed', note: 'Exit code 1', endedAt: Date.now(), canStop: false })] });
    await show(tasks);
    expect(container.textContent).toContain('Running 1');
    expect(container.textContent).toContain('Finished 1');
    expect(container.textContent).toContain('Failed · Exit code 1');
    await press('npm run dev');
    expect(container.textContent).toContain('ready on 3000');
    await press('Stop: npm run dev');
    expect(tasks.stop).toHaveBeenCalledWith('command:1');
  });

  it('asks before it stops them all', async () => {
    const tasks = board({ running: [row({}), row({ id: 'command:3', title: 'sleep 9' })] });
    await show(tasks);
    await press('Stop all');
    expect(tasks.stop).not.toHaveBeenCalled();
    await press('Stop them');
    expect(tasks.stop).toHaveBeenCalledWith();
  });

  it('shows what a helper said and did, and links a run to its conversation', async () => {
    const open = vi.fn();
    await show(board({
      running: [row({ id: 'helper:1', kind: 'helper', title: 'Check links' }), row({ id: 'run:1', kind: 'run', title: 'Docs', sessionId: 's9' })],
      read: async (id) => (id === 'helper:1' ? { text: 'Check links', steps: [{ kind: 'said', text: 'Reading the README.' }, { kind: 'did', text: 'Read README.md', detail: 'hello' }] } : { text: 'Working' }),
    }), open);
    await press('Check links');
    expect(container.textContent).toContain('Reading the README.');
    expect(container.textContent).toContain('Read README.md');
    await press('Docs');
    await press('Open its conversation');
    expect(open).toHaveBeenCalledWith('s9');
  });

  it('renders what a helper was asked as markdown', async () => {
    await show(board({
      running: [row({ id: 'helper:1', kind: 'helper', title: 'Check links' })],
      read: async () => ({ text: 'Check **the login**', steps: [{ kind: 'said', text: 'Reading the README.' }] }),
    }));
    await press('Check links');
    expect(container.querySelector('strong')?.textContent).toBe('the login');
    expect(container.textContent).not.toContain('**the login**');
  });

  it('shows what a helper asked, found or is quiet about, beside its name', async () => {
    await show(board({
      running: [
        row({ id: 'helper:2', kind: 'helper', title: 'Schema', note: 'Asks: which table holds the invoices?' }),
        row({ id: 'helper:3', kind: 'helper', title: 'Tests', note: 'Quiet for 6 min' }),
        row({ id: 'helper:4', kind: 'helper', title: 'Docs', note: 'Found: the README is stale' }),
      ],
    }));
    expect(container.textContent).toContain('Schema');
    expect(container.textContent).toContain('Asks: which table holds the invoices?');
    expect(container.textContent).toContain('Quiet for 6 min');
    expect(container.textContent).toContain('Found: the README is stale');
  });

  it('shows a task waiting on another, with what it waits for', async () => {
    await show(board({
      running: [row({ id: 'item:1', kind: 'item', title: 'Write the migration', state: 'waiting', note: 'Waits for Design the schema', canStop: false })],
    }));
    expect(container.textContent).toContain('Write the migration');
    expect(container.textContent).toContain('Waits for Design the schema');
  });

  it('writes times short', () => {
    expect([clock(4_000), clock(65_000), clock(3_720_000)]).toEqual(['4s', '1m 5s', '1h 2m']);
  });

  it('shows a note that could not be sent as an alert in the danger tone, and a sent note as a status', async () => {
    const message = vi.fn().mockRejectedValueOnce(new Error('The helper has stopped.')).mockResolvedValueOnce('Sent.');
    await show(board({ running: [row({ id: 'helper:2', kind: 'helper', title: 'Check links', canMessage: true })], message }));
    await press('Check links');
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Note for this task"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(input, 'Look at the README'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await new Promise((done) => setTimeout(done, 0)); });
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The helper has stopped.');
    expect(alert?.className).toContain('text-danger');
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await new Promise((done) => setTimeout(done, 0)); });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Sent.');
  });

  it('says a working helper is taking a while after 45 seconds with no new words or steps', async () => {
    vi.useFakeTimers();
    try {
      await show(board({
        running: [row({ id: 'helper:1', kind: 'helper', title: 'Check links' })],
        read: async () => ({ text: 'Check links', steps: [{ kind: 'said', text: 'Reading the README.' }] }),
      }));
      await press('Check links');
      expect(container.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(container.textContent).toContain('The model is taking a while');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a team as one card: its members once, what each does or waits for, how it ended, and unread messages', async () => {
    const team: TeamCard = {
      title: 'Fix the parser', reason: 'Two modules', startedAt: Date.now() - 120_000, working: 2, unread: 1, stoppable: 2,
      members: [
        { id: 'helper:r/h1', helperId: 'h1', role: 'Tokenizer', state: 'running', doing: 'Edited tokenizer.ts', items: ['Write the tokenizer'], unread: 1, canMessage: true, canStop: true },
        { id: 'helper:r/h2', helperId: 'h2', role: 'Reviewer', state: 'running', waitingFor: { file: 'src/parse.ts', holder: 'Tokenizer', since: Date.now() }, items: [], unread: 0, canMessage: true, canStop: true },
        { id: 'helper:r/h3', helperId: 'h3', role: 'Docs', state: 'done', outcome: 'Check failed: npm test.', items: ['Update the readme'], unread: 0, canMessage: false, canStop: false },
        { id: 'helper:r/h4', helperId: 'h4', role: 'Schema', state: 'cut_off', outcome: 'Stopped by a restart', items: [], unread: 0, canMessage: false, canStop: false },
      ],
    };
    const tasks = board({
      team,
      running: [row({ id: 'helper:r/h1', kind: 'helper', title: 'Write the tokenizer', by: 'Tokenizer', state: 'running' }), row({ id: 'helper:r/h2', kind: 'helper', title: 'Review the parser', state: 'running' })],
      finished: [row({ id: 'helper:r/h3', kind: 'helper', title: 'Update docs', state: 'done', endedAt: Date.now() }), row({ id: 'helper:r/h4', kind: 'helper', title: 'Pick the schema', state: 'lost', endedAt: Date.now() })],
    });
    await show(tasks);
    const text = container.textContent ?? '';
    expect(text).toContain('Fix the parser');
    expect(text).toContain('4 helpers, 2 working · 1 unread message');
    expect(text).toContain('Edited tokenizer.ts · 1 unread message');
    expect(text).toContain('Waits for src/parse.ts, held by Tokenizer, since');
    expect(text).toContain('Done · Docs · Check failed: npm test.');
    expect(text).toContain('Stopped by a restart');
    // Each member is listed once, in the card, and not again below it.
    expect(text.split('Write the tokenizer').length - 1).toBe(1);
    expect(container.querySelector('[aria-label="Finished tasks"]')).toBeNull();
    expect(container.querySelector('[aria-label="Running tasks"]')).toBeNull();
  });

  it('stops only the team\'s helpers that can be stopped, after a confirm', async () => {
    const team: TeamCard = {
      title: 'Fix the parser', reason: '', startedAt: Date.now(), working: 1, unread: 0, stoppable: 1,
      members: [
        { id: 'helper:r/h1', helperId: 'h1', role: 'Tokenizer', state: 'running', doing: 'Working', items: [], unread: 0, canMessage: true, canStop: true },
        { id: 'helper:r/h2', helperId: 'h2', role: 'Docs', state: 'done', outcome: 'No checks ran', items: [], unread: 0, canMessage: false, canStop: false },
      ],
    };
    const tasks = board({ team, running: [row({ id: 'helper:r/h1', kind: 'helper', title: 'Tokenizer job', state: 'running' }), row({ id: 'command:9', title: 'npm run dev' })] });
    await show(tasks);
    await press('Stop team');
    expect(tasks.stop).not.toHaveBeenCalled();
    await press('Stop the team');
    expect(tasks.stop).toHaveBeenCalledTimes(1);
    expect(tasks.stop).toHaveBeenCalledWith('helper:r/h1');
  });

  it('names a member by its one item, and has no second Stop all when nothing below the team can be stopped (seen in a real run)', async () => {
    const team: TeamCard = {
      title: 'Add three modules', reason: '', startedAt: Date.now(), working: 2, unread: 0, stoppable: 2,
      members: ['h1', 'h2'].map((id) => ({ id: `helper:r/${id}`, helperId: id, role: 'implementer', state: 'running' as const, doing: 'Read package.json', items: [`Add module ${id}`], unread: 0, canMessage: true, canStop: true })),
    };
    const helper = (id: string) => row({ id: `helper:r/${id}`, kind: 'helper', title: `Create src/${id}.js exporting a long instruction`, state: 'running', canStop: true });
    await show(board({ team, running: [helper('h1'), helper('h2'), row({ id: 'item:test', kind: 'item', title: 'Run npm test', canStop: false })] }));
    expect(container.textContent).toContain('Add module h1');
    expect(container.textContent).not.toContain('Create src/h1.js');
    expect(container.querySelector('[aria-label="Stop all"]')).toBeNull();
    expect(container.querySelector('[aria-label="Stop team"]')).not.toBeNull();
  });

  it('has no team card for a plan that is one agent', async () => {
    await show(board({ running: [row({ id: 'helper:1', kind: 'helper', title: 'Check links' })] }));
    expect(container.querySelector('[aria-label="Team"]')).toBeNull();
    expect(container.textContent).toContain('Check links');
  });
});
