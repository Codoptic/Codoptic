import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunRecapCard, markSeen, markUnread, seenUntil } from '../RunRecap';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => host.remove());

describe('the recap card', () => {
  it('shows the files, the last check in words, and what it waits for, and can be dismissed', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<RunRecapCard recap={{ files: ['a.md', 'b.csv', 'c.png', 'd.pdf'], check: { text: 'npm test', tone: 'bad' }, waits: 'your answer' }} />));
    expect(host.textContent).toContain('4 files changed: a.md, b.csv, c.png, and 1 more');
    expect(host.textContent).toContain('Last check failed: npm test');
    expect(host.textContent).toContain('Waiting for your answer.');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click());
    expect(host.textContent).toBe('');
    await act(async () => root.unmount());
  });
});

describe('the look at each run', () => {
  it('only moves forward and keeps the newest runs', () => {
    markSeen('r1', 500);
    markSeen('r1', 300);
    expect(seenUntil('r1')).toBe(500);
    expect(seenUntil('none')).toBe(0);
  });

  it('marking unread lets the list treat the run as new again', () => {
    markSeen('r1', 500);
    markUnread('r1');
    expect(seenUntil('r1')).toBe(0);
  });
});
