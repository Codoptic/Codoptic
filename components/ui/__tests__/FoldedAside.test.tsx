import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { ASIDE_LIMIT, FoldedAside, longAsides } from '../FoldedAside';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const long = 'x'.repeat(ASIDE_LIMIT + 1);

it('folds long talk between steps, never the answer of a turn', () => {
  const folded = longAsides([
    { id: 'ask', said: 'person' },
    { id: 'thinking', said: 'agent', text: long },
    { id: 'tools', said: 'other' },
    { id: 'short', said: 'agent', text: 'Reading the file.' },
    { id: 'answer', said: 'agent', text: long },
    { id: 'again', said: 'person' },
    { id: 'writing', said: 'agent', text: long },
  ]);
  expect([...folded]).toEqual(['thinking']);
});

it('keeps every word and opens on request', () => {
  const box = document.createElement('div');
  const root = createRoot(box);
  act(() => root.render(<FoldedAside><p>{long}</p></FoldedAside>));
  const button = box.querySelector('button')!;
  expect(box.textContent).toContain(long);
  expect(button.getAttribute('aria-expanded')).toBe('false');
  act(() => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('true');
  act(() => root.unmount());
});
