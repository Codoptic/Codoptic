// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Conversation, type ConversationProps } from '../Conversation';
import { startersFor, STARTERS } from '../firstRun';
import type { TicSettings } from '@/lib/tic/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const off: Pick<TicSettings, 'apple' | 'google'> = {};
const calendarOn: Pick<TicSettings, 'apple' | 'google'> = { apple: { on: true } };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function props(over: Partial<ConversationProps> = {}): ConversationProps {
  return {
    name: 'Tic', entries: [], approvals: [], pending: [], queued: [], live: null, busy: false, slow: false, answering: null, now: Date.now(),
    greeting: 'Good morning', face: { state: 'idle', colour: '#7d95ff', look: 'orbit' },
    onAnswer: vi.fn(), onSuggest: vi.fn(), onChoose: vi.fn(), onOwnAnswer: vi.fn(), onEdit: vi.fn(), onRetry: vi.fn(), onStop: vi.fn(), onUnqueue: vi.fn(),
    ...over,
  };
}

const starter = (label: string) => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.startsWith(label)) as HTMLButtonElement | undefined;

describe('first run on an empty conversation', () => {
  it('shows the greeting, one line on what Tic does, and the starters, with no tour', async () => {
    await act(async () => { root.render(<Conversation {...props({ settings: off, onSettings: vi.fn() })} />); });
    const text = container.textContent ?? '';
    expect(text).toContain('Good morning.');
    expect(text).toContain('Tic can remind you, keep a list');
    expect(text).not.toContain('Say what you need');
    expect(container.querySelectorAll('ul li button')).toHaveLength(STARTERS.length);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('puts a fill starter into the box for the person to edit', async () => {
    const onSuggest = vi.fn();
    await act(async () => { root.render(<Conversation {...props({ settings: off, onSettings: vi.fn(), onSuggest })} />); });
    await act(async () => { starter('Remind me to pay the power bill on Friday.')!.click(); });
    expect(onSuggest).toHaveBeenCalledWith('Remind me to pay the power bill on Friday.');
  });

  it('sends a send starter once its connection is on', async () => {
    const onChoose = vi.fn();
    const onSettings = vi.fn();
    await act(async () => { root.render(<Conversation {...props({ settings: calendarOn, onSettings, onChoose })} />); });
    await act(async () => { starter('Plan my day')!.click(); });
    expect(onChoose).toHaveBeenCalledWith('Plan my day from my calendar.');
    expect(onSettings).not.toHaveBeenCalled();
  });

  it('says plainly what is missing, and opens Settings instead of sending', async () => {
    const onChoose = vi.fn();
    const onSettings = vi.fn();
    await act(async () => { root.render(<Conversation {...props({ settings: off, onSettings, onChoose })} />); });
    expect(starter('Plan my day')!.textContent).toContain('Needs a calendar. Connect one in Settings.');
    await act(async () => { starter('Plan my day')!.click(); });
    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('keeps every starter target at least 44px tall', async () => {
    await act(async () => { root.render(<Conversation {...props({ settings: off, onSettings: vi.fn() })} />); });
    const buttons = Array.from(container.querySelectorAll('ul li button'));
    expect(buttons.every((item) => item.className.includes('min-h-11'))).toBe(true);
  });
});

describe('startersFor reads the connections', () => {
  it('marks the calendar starter missing until Apple or Google is on', () => {
    expect(startersFor(off).find((item) => item.id === 'plan')!.missing).toBe(true);
    expect(startersFor(calendarOn).find((item) => item.id === 'plan')!.missing).toBe(false);
    expect(startersFor({ google: { on: true } }).find((item) => item.id === 'plan')!.missing).toBe(false);
    expect(startersFor(off).find((item) => item.id === 'reminder')!.missing).toBe(false);
  });
});
