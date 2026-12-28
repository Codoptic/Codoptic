// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { ThreadItems } from '../Thread';
import type { ChoiceEntry } from '../liveTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the outside-words label', () => {
  it('shows once, on the first reply after the chat read outside words', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const entries = [
      { id: 'a', at: 1, role: 'tic', text: 'Before.' },
      { id: 'b', at: 2, role: 'tic', text: 'First after.', untrusted: true },
      { id: 'c', at: 3, role: 'you', text: 'who are you' },
      { id: 'd', at: 4, role: 'tic', text: 'I am Tic.', untrusted: true },
    ] as ChoiceEntry[];
    act(() => root.render(<ol><ThreadItems entries={entries} now={4} name="Tic" /></ol>));
    expect(host.textContent!.split('Outside words read from here on').length - 1).toBe(1);
    expect(host.textContent).not.toContain('Words from someone else');
    act(() => root.unmount());
    host.remove();
  });
});
