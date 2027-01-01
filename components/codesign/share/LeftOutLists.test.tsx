import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeftOutLists, type LeftOutState } from './LeftOutLists';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const line = (key: string, text: string) => ({ key, boardId: 'bA', boardName: 'Spring menu', text });
const EMPTY: LeftOutState = { removed: [], notChecked: [], notOnShow: [] };

function show(lists: LeftOutState, onKeep = vi.fn()) {
  act(() => root.render(<LeftOutLists lists={lists} busy={false} onKeep={onKeep} />));
  return onKeep;
}

describe('LeftOutLists', () => {
  it('shows nothing at all when every list is empty', () => {
    show(EMPTY);
    expect(host.textContent).toBe('');
  });

  it('names each left-out text with its board, and gives each line its own Keep it', () => {
    const onKeep = show({ ...EMPTY, removed: [line('k1', 'Secret plan'), line('k2', 'Staff note')] });
    expect(host.textContent).toContain('Left out of the copy');
    expect(host.textContent).toContain('Spring menu');
    const buttons = [...host.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Keep it', 'Keep it']);
    expect(buttons[0]!.getAttribute('aria-label')).toContain('Secret plan');
    act(() => buttons[1]!.click());
    expect(onKeep).toHaveBeenCalledWith('k2');
  });

  it('after Keep it, focus goes to the next line', () => {
    const onKeep = vi.fn();
    act(() => root.render(<LeftOutLists lists={{ ...EMPTY, removed: [line('k1', 'Secret plan'), line('k2', 'Staff note')] }} busy={false} onKeep={onKeep} />));
    act(() => host.querySelectorAll('button')[0]!.click());
    expect(onKeep).toHaveBeenCalledWith('k1');
    // The copy is read again: the first line has gone and the second is left.
    act(() => root.render(<LeftOutLists lists={{ ...EMPTY, removed: [line('k2', 'Staff note')] }} busy={false} onKeep={onKeep} />));
    expect(document.activeElement).toBe(host.querySelector('button'));
  });

  it('could-not-check and not-on-show are quiet lists that open, and are closed at first', () => {
    show({ ...EMPTY, notChecked: [line('n1', 'Maybe hidden')], notOnShow: [line('o1', 'field words')] });
    const details = [...host.querySelectorAll('details')];
    expect(details.map((d) => d.querySelector('summary')?.textContent)).toEqual([
      expect.stringContaining('Could not be checked'),
      expect.stringContaining('Not on show'),
    ]);
    expect(details.every((d) => !d.open)).toBe(true);
    expect(host.querySelector('button')).toBeNull();
  });
});
