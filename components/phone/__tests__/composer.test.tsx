import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunView } from '@/lib/remote/types';
import { spoken } from '@/components/code-space/voice/useVoiceInput';
import { addWords, RunScreen } from '../RunScreen';
import { heldFor, saveHeld } from '../kept';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const run = (live: boolean): RunView => ({ runId: 'r', project: 'p', title: 'Task', mode: 'code', state: live ? 'working' : 'done', startedAt: 1, updatedAt: 1, turns: 1, tokens: 0, live, canSay: true }) as RunView;

describe('the phone’s message box', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => { host = document.body.appendChild(document.createElement('div')); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const show = (live: boolean, goal?: object) => act(() => root.render(<RunScreen run={run(live)} feed={{ runId: 'r', items: [], plan: [], loaded: true, goal: goal as never }} needs={[]} live line="live" heardAt={null} onRetry={() => {}} onBack={() => {}} onGone={() => {}} onNeed={() => {}} onSaid={() => {}} />));
  const button = (label: string) => host.querySelector(`button[aria-label="${label}"]`);

  it('offers the microphone until there are words, then Send', () => {
    show(false);
    expect(button('Speak your message')).not.toBeNull();
    expect(button('Send')).toBeNull();
    const box = host.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Hello');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Speak your message')).toBeNull();
    expect(button('Send')).not.toBeNull();
  });

  const typeWords = (words: string) => act(() => {
    const box = host.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const showLine = (live: boolean) => act(() => root.render(<RunScreen run={run(live)} feed={{ runId: 'r', items: [], plan: [], loaded: true }} needs={[]} live={live} line={live ? 'live' : 'waiting'} heardAt={null} onRetry={() => {}} onBack={() => {}} onGone={() => {}} onNeed={() => {}} onSaid={() => {}} />));

  it('holds a message written while the line is down, and says it is waiting', () => {
    localStorage.clear();
    showLine(false);
    typeWords('Check the login');
    expect(host.querySelector('textarea')!.disabled).toBe(false);
    act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(host.textContent).toContain('1 message waiting');
    expect(heldFor('r').map((item) => item.text)).toEqual(['Check the login']);
    expect(host.querySelector('textarea')!.value).toBe('');
    localStorage.clear();
  });

  it('sends a held message once, under its own name, when the line is back', async () => {
    localStorage.clear();
    saveHeld('r', [{ requestId: 'held-1', runId: 'r', text: 'Held words', at: Date.now() }]);
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, said: 'Sent.' });
    }));
    showLine(true);
    await act(async () => undefined);
    expect(bodies).toEqual([expect.objectContaining({ do: 'say', runId: 'r', text: 'Held words', requestId: 'held-1' })]);
    expect(heldFor('r')).toEqual([]);
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('keeps what was typed through a reload, for the same session only', () => {
    localStorage.clear();
    showLine(true);
    typeWords('Half a thought');
    act(() => root.unmount());
    root = createRoot(host);
    showLine(true);
    expect(host.querySelector('textarea')!.value).toBe('Half a thought');
    localStorage.clear();
  });

  it('takes pictures and files while the agent works too', () => {
    show(false);
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
    show(true);
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
  });

  it('leaves out what a speech model writes for sounds', () => {
    expect(['[music]', ' (silence) ', '[BLANK_AUDIO]', 'run [noise] the tests', 'use f(x)'].map(spoken)).toEqual(['', '', '', 'run the tests', 'use f(x)']);
  });

  it('adds spoken words after written ones', () => {
    expect(addWords('', 'run the tests')).toBe('run the tests');
    expect(addWords('First ', 'run the tests')).toBe('First run the tests');
  });
});
