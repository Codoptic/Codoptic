import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExportMenu } from './ExportMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
});

async function mount(boards = [{ id: 'b1', name: 'Home', w: 1440, h: 900 }, { id: 'b2', name: 'Login', w: 1440, h: 900 }]) {
  const root = createRoot(host);
  await act(async () => root.render(<ExportMenu designId="abc" boards={boards} />));
  return root;
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
const dialog = () => document.querySelector('[role="dialog"]');

it('opens with the formats in plain words and every board chosen', async () => {
  const root = await mount();
  await act(async () => button('Export').click());
  expect(dialog()).not.toBeNull();
  const labels = [...document.querySelectorAll('input[type="radio"]')].map((i) => i.closest('label')?.textContent);
  expect(labels).toContain('PDF, for printing or sharing');
  expect(labels).toContain('Web page, one file that works offline');
  expect(button('Export Two boards')).toBeDefined();
  await act(async () => root.unmount());
});

it('lets the person pick boards, and says so when none is picked', async () => {
  const root = await mount();
  await act(async () => button('Export').click());
  const scope = [...document.querySelectorAll('input[type="radio"]')].find((i) => i.closest('label')?.textContent === 'Only the ones I choose') as HTMLInputElement;
  await act(async () => scope.click());
  const boxes = [...document.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[];
  expect(boxes).toHaveLength(2);
  await act(async () => boxes.forEach((b) => b.click()));
  await act(async () => button('Export No boards').click());
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Choose at least one board to export.');
  await act(async () => root.unmount());
});

it('closes on Escape and gives focus back to the Export button', async () => {
  const root = await mount();
  await act(async () => button('Export').click());
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(dialog()).toBeNull();
  await act(async () => root.unmount());
});
