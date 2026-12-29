// @vitest-environment happy-dom
/** The line under a reply with what Tic learned: Keep, Forget, decided words, and the memory panel's confirmed labels. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreadItems } from '../Thread';
import { MemoryPanel } from '../MemoryPanel';
import type { ChoiceEntry } from '../liveTypes';
import type { MemoryItem, TicProfile } from '@/lib/tic/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

const now = Date.now();
const you: ChoiceEntry = { id: 'e1', at: now, role: 'you', text: 'I prefer trains and I work in Sydney.' };
const reply = (learned: ChoiceEntry['learned']): ChoiceEntry => ({ id: 'e2', at: now, role: 'tic', text: 'Noted for trips.', learned });
const button = (label: string) => container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;

describe('the learned line under a reply', () => {
  it('shows each fact in one group, with Keep and Forget at 44px and in use until answered', async () => {
    await act(async () => {
      root.render(<ol><ThreadItems entries={[you, reply([
        { id: 'm1', text: 'You prefer trains', from: ['e1'] },
        { id: 'm2', text: 'You work in Sydney', from: ['e1'] },
      ])]} now={now} name="Tic" onKeepFact={vi.fn()} onForgetFact={vi.fn()} /></ol>);
    });
    expect(container.querySelectorAll('[aria-label="Learned from your words"]')).toHaveLength(1);
    expect(button('Keep: You prefer trains')!.className).toContain('min-h-11');
    expect(button('Forget: You work in Sydney')).not.toBeNull();
  });

  it('sends Keep and Forget with the fact id', async () => {
    const onKeepFact = vi.fn();
    const onForgetFact = vi.fn();
    await act(async () => {
      root.render(<ol><ThreadItems entries={[you, reply([{ id: 'm1', text: 'You prefer trains', from: ['e1'] }, { id: 'm2', text: 'You work in Sydney', from: ['e1'] }])]} now={now} name="Tic" onKeepFact={onKeepFact} onForgetFact={onForgetFact} /></ol>);
    });
    await act(async () => { button('Keep: You prefer trains')!.click(); });
    await act(async () => { button('Forget: You work in Sydney')!.click(); });
    expect(onKeepFact).toHaveBeenCalledWith('m1');
    expect(onForgetFact).toHaveBeenCalledWith('m2');
  });

  it('says what was decided and offers no buttons for a decided fact', async () => {
    await act(async () => {
      root.render(<ol><ThreadItems entries={[you, reply([
        { id: 'm1', text: 'You prefer trains', from: ['e1'], decided: 'kept' },
        { id: 'm2', text: 'You work in Sydney', from: ['e1'], decided: 'forgotten' },
      ])]} now={now} name="Tic" onKeepFact={vi.fn()} onForgetFact={vi.fn()} /></ol>);
    });
    expect(container.textContent).toContain('Kept');
    expect(container.textContent).toContain('Forgotten');
    expect(button('Keep: You prefer trains')).toBeNull();
  });

  it('shows the words but no buttons in a past conversation', async () => {
    await act(async () => {
      root.render(<ol><ThreadItems readOnly entries={[you, reply([{ id: 'm1', text: 'You prefer trains', from: ['e1'] }])]} now={now} name="Tic" /></ol>);
    });
    expect(container.textContent).toContain('You prefer trains');
    expect(button('Keep: You prefer trains')).toBeNull();
  });

  it('is absent on a reply with nothing learned', async () => {
    await act(async () => {
      root.render(<ol><ThreadItems entries={[you, reply(undefined)]} now={now} name="Tic" /></ol>);
    });
    expect(container.querySelector('[aria-label="Learned from your words"]')).toBeNull();
  });
});

describe('the memory panel says which facts are confirmed', () => {
  const tic: TicProfile = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 };
  const memory: MemoryItem[] = [
    { id: 'm1', text: 'You prefer trains', at: 1, origin: 'tic' },
    { id: 'm2', text: 'You work in Sydney', at: 1, origin: 'you' },
  ];

  it('labels learned facts as not confirmed, offers Keep, and labels kept ones as confirmed', async () => {
    const act_ = vi.fn(async () => ({ ok: true as const }));
    await act(async () => {
      root.render(<MemoryPanel tic={tic} memory={memory} live act={act_} onExport={vi.fn()} />);
    });
    expect(container.textContent).toContain('Not confirmed yet');
    expect(container.textContent).toContain('Confirmed · You told Tic');
    await act(async () => { button('Keep: You prefer trains')!.click(); });
    expect(act_).toHaveBeenCalledWith({ do: 'memory.confirm', tic: 'tic_1', id: 'm1' });
  });
});
