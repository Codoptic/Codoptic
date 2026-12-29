import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NeedView, QuestionView } from '@/lib/remote/types';
import { DecisionSheet } from '../DecisionSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const store: QuestionView = { id: 'q1', header: 'Store', question: 'Which store?', several: false, options: [{ label: 'Redis', recommended: true, description: 'Fast' }, { label: 'SQLite' }] };
const checks: QuestionView = { id: 'q2', header: 'Checks', question: 'Which checks?', several: true, options: [{ label: 'Lint' }, { label: 'Tests' }] };
const name: QuestionView = { id: 'q3', question: 'What name?', several: false, options: [] };
const need = (questions: QuestionView[], id = 'question:r'): NeedView => ({ id, kind: 'question', runId: 'r', project: 'p', task: 't', since: Date.now(), questionId: 'q1', message: { headline: 'h', project: 'p', task: 't', choices: [], urgent: false } as never, questions });

describe('the question sheet', () => {
  let root: Root;
  let host: HTMLDivElement;
  let calls: Array<Record<string, unknown>>;
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    calls = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return Response.json({ ok: true, said: 'Sent.' }); }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  const show = (item: NeedView, live = true) => act(() => root.render(<DecisionSheet need={item} live={live} onClose={() => {}} onDone={() => {}} onChanges={() => {}} />));
  const find = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.includes(label)) as HTMLButtonElement;
  const tap = (label: string) => act(() => { find(label).click(); vi.advanceTimersByTime(300); });
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const write = (text: string) => act(() => {
    const box = document.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const heading = () => document.querySelector('h3')?.textContent;

  it('goes through all questions, shows the answers, and sends them in one message', async () => {
    show(need([store, checks, name]));
    tap('Redis');
    expect(heading()).toBe('Which checks?');
    tap('Lint');
    tap('Tests');
    tap('Next');
    expect(heading()).toBe('What name?');
    write('Atlas');
    tap('Check answers');
    expect(heading()).toBe('Your answers');
    expect(document.body.textContent).toContain('Lint, Tests');
    expect(calls).toHaveLength(0);
    tap('Send 3 answers');
    await flush();
    expect(calls).toEqual([expect.objectContaining({ do: 'answers', runId: 'r', answers: [{ questionId: 'q1', picks: ['Redis'] }, { questionId: 'q2', picks: ['Lint', 'Tests'] }, { questionId: 'q3', picks: [], text: 'Atlas' }] })]);
  });

  it('an earlier answer can be changed before sending, and a question can be left to the agent', async () => {
    show(need([store, checks]));
    tap('Redis');
    tap('You decide');
    expect(document.body.textContent).toContain('The agent decides');
    tap('Which store?');
    tap('SQLite');
    tap('Send 2 answers');
    await flush();
    expect(calls[0]?.answers).toEqual([{ questionId: 'q1', picks: ['SQLite'] }, { questionId: 'q2', picks: [] }]);
  });

  it('answers survive the sheet being closed', () => {
    show(need([store, checks]));
    tap('Redis');
    act(() => root.render(null));
    show(need([store, checks]));
    expect(heading()).toBe('Which checks?');
    tap('Store');
    expect(document.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Redis');
  });

  it('one question has no tabs and is sent straight away', async () => {
    show(need([store]));
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    tap('Redis');
    expect(calls).toHaveLength(0);
    tap('Send answer');
    await flush();
    expect(calls[0]?.answers).toEqual([{ questionId: 'q1', picks: ['Redis'] }]);
  });

  it('renders a question, its reason and its options as markdown', () => {
    show(need([{ id: 'q1', header: 'Store', question: 'Which **store**?', why: 'It is **shared**.', several: false, options: [{ label: '**Redis**', description: 'Keeps `keys` in memory.' }] }]));
    expect([...document.body.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['store', 'shared', 'Redis']);
    expect(document.body.querySelector('code')?.textContent).toBe('keys');
    expect([...document.body.querySelectorAll('.phone-words')].map((node) => node.textContent).join(' ')).not.toContain('**store**');
  });

  it('without a connection answers can be chosen but not sent', () => {
    show(need([store, checks]), false);
    tap('Redis');
    tap('Lint');
    tap('Check answers');
    expect(find('Send 2 answers').disabled).toBe(true);
  });
});
