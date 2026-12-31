// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { TicCards } from '../TicCards';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(node: React.ReactElement): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
  return container;
}

describe('a card under a reply', () => {
  it('shows its title, its line and one button that opens the page', () => {
    const box = render(<TicCards cards={[{ title: 'Connect Neon', text: 'Run SQL on Postgres databases.', button: 'Connect', href: '/plugins?app=neon' }]} />);
    expect(box.textContent).toContain('Connect Neon');
    expect(box.textContent).toContain('Run SQL on Postgres databases.');
    const link = box.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/plugins?app=neon');
    expect(link?.textContent).toBe('Connect');
  });

  // The first cards drawn in the real app, on 1 January 2027, were white on white in the light theme.
  it('uses a text colour on a surface colour, and the accent for its button', () => {
    const box = render(<TicCards cards={[{ title: 'Connect Neon', text: 'Run SQL.', button: 'Connect', href: '/plugins?app=neon' }]} />);
    const inkOf = (node: Element, kind: 'text' | 'bg') => Number(new RegExp(`(?:^| )${kind}-ink-(\\d+)`).exec(node.className)?.[1]);
    const card = box.querySelector('a')!.parentElement!;
    expect(inkOf(card, 'bg')).toBeGreaterThanOrEqual(850);
    for (const line of card.querySelectorAll('p')) expect(inkOf(line, 'text')).toBeLessThanOrEqual(300);
    expect(box.querySelector('a')!.className).toContain('bg-accent');
    expect(box.querySelector('a')!.className).toContain('text-on-accent');
  });
});
