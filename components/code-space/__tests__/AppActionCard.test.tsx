import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AppActionCard } from '../AppActionCard';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('AppActionCard: one button that opens the Plugins page for one app', () => {
  it('shows the title, the purpose, and a link to /plugins?app=<id>', () => {
    const el = render(<AppActionCard title="Connect Neon" detail="Manage Postgres projects." action={{ label: 'Connect', href: '/plugins?app=neon' }} status="pending" />);
    expect(el.textContent).toContain('Connect Neon');
    expect(el.textContent).toContain('Manage Postgres projects.');
    const link = el.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/plugins?app=neon');
    expect(link?.textContent).toBe('Connect');
  });

  it('shows exactly one button', () => {
    const el = render(<AppActionCard title="Neon needs you to sign in again" action={{ label: 'Sign in again', href: '/plugins?app=neon' }} status="warning" />);
    expect(el.querySelectorAll('a')).toHaveLength(1);
    expect(el.querySelector('a')?.textContent).toBe('Sign in again');
  });
});
