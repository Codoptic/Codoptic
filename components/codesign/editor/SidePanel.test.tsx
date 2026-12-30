import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { SidePanel } from './SidePanel';
import { PANELS } from './panels/registry';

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

function render(tab: string, onTab = vi.fn()) {
  const design = buildSample(SAMPLES[1]!).design;
  act(() => root.render(
    <SidePanel design={design} tab={tab} onTab={onTab} board={null} selected={[]} measured={{}} select={vi.fn()} apply={vi.fn()} draft={vi.fn()} onClose={vi.fn()} />,
  ));
  return { onTab };
}

const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];

describe('SidePanel tabs', () => {
  it('shows the most used panels as tabs, and the rest behind one More menu', () => {
    render('properties');
    const shown = tabs().map((t) => t.getAttribute('aria-label'));
    expect(shown.length).toBe(PANELS.filter((p) => p.primary).length);
    expect(shown).toEqual(PANELS.filter((p) => p.primary).map((p) => p.label));
    const more = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    expect(more).not.toBeNull();
    act(() => more.click());
    const items = [...host.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent?.trim());
    expect(items).toEqual(PANELS.filter((p) => !p.primary).map((p) => p.label));
  });

  it('gives every panel its own icon, so Chat and Comments can be told apart', () => {
    const icons = PANELS.map((p) => p.icon);
    expect(new Set(icons).size).toBe(PANELS.length);
  });

  it('moves between tabs with the arrow keys', () => {
    const { onTab } = render('properties');
    const first = tabs()[0]!;
    act(() => first.focus());
    act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(onTab).toHaveBeenCalledWith(PANELS.filter((p) => p.primary)[1]!.id);
  });

  it('closes the More menu with Escape', () => {
    render('properties');
    const more = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    act(() => more.click());
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    act(() => host.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });

  it('keeps the close button on the same row as the tabs', () => {
    render('chat');
    const row = host.querySelector('[role="tablist"]')!.parentElement!;
    expect(row.querySelector('button[aria-label="Close the panel"]')).not.toBeNull();
  });
});
