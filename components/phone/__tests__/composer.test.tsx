import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunView } from '@/lib/remote/types';
import { spoken } from '@/components/code-space/voice/useVoiceInput';
import { addWords, RunScreen } from '../RunScreen';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const run = (live: boolean): RunView => ({ runId: 'r', project: 'p', title: 'Task', mode: 'code', state: live ? 'working' : 'done', startedAt: 1, updatedAt: 1, turns: 1, tokens: 0, live, canSay: true }) as RunView;

describe('the phone’s message box', () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => { host = document.body.appendChild(document.createElement('div')); root = createRoot(host); });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  const show = (live: boolean, goal?: object) => act(() => root.render(<RunScreen run={run(live)} feed={{ runId: 'r', items: [], plan: [], loaded: true, goal: goal as never }} needs={[]} live onBack={() => {}} onGone={() => {}} onNeed={() => {}} onSaid={() => {}} />));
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
