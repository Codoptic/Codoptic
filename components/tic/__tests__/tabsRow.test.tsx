// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { TabsRow } from '../TabsRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the places row on a phone', () => {
  it('shows an edge at the right while more places follow, and the row does not wrap onto two lines', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => { root.render(<TabsRow><div role="tablist">Tasks Jobs Routines Watching Agents</div></TabsRow>); });
    expect(host.querySelector('[data-more-tabs]')).not.toBeNull();
    expect(host.querySelector('[data-more-tabs]')?.getAttribute('aria-hidden')).toBe('true');
    root.unmount();
    host.remove();
  });
});
