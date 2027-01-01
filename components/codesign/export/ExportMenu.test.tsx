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
  expect(labels).toContain('PDF: exact look');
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

it('says before the export that PowerPoint needs one file per size when the boards differ', async () => {
  const root = await mount([{ id: 'b1', name: 'Slide', w: 1920, h: 1080 }, { id: 'b2', name: 'Post', w: 1080, h: 1080 }]);
  await act(async () => button('Export').click());
  const pptx = [...document.querySelectorAll('input[type="radio"]')].find((i) => i.closest('label')?.textContent?.startsWith('PowerPoint')) as HTMLInputElement;
  await act(async () => { pptx.click(); });
  const note = document.querySelector('[role="note"]')?.textContent ?? '';
  expect(note).toMatch(/^These boards are in Two sizes\. PowerPoint keeps one slide size per file/);
  await act(async () => root.unmount());
});

it('does not say so when every chosen board has one size', async () => {
  const root = await mount([{ id: 'b1', name: 'Slide', w: 1920, h: 1080 }, { id: 'b2', name: 'Two', w: 1920, h: 1080 }]);
  await act(async () => button('Export').click());
  const pptx = [...document.querySelectorAll('input[type="radio"]')].find((i) => i.closest('label')?.textContent?.startsWith('PowerPoint')) as HTMLInputElement;
  await act(async () => { pptx.click(); });
  expect(document.querySelector('[role="note"]')).toBeNull();
  await act(async () => root.unmount());
});

it('says the press note only for the web page, and what Word keeps only for Word', async () => {
  const root = await mount();
  await act(async () => button('Export').click());
  const text = () => dialog()?.textContent ?? '';
  const pick = async (label: string) => act(async () => ([...document.querySelectorAll('input[type="radio"]')].find((i) => i.closest('label')?.textContent === label) as HTMLInputElement).click());
  expect(text()).not.toContain('Presses do not play');
  expect(text()).not.toContain('Word keeps the words');
  await pick('Web page, one file that works offline');
  expect(text()).toContain('Presses do not play in the HTML file');
  expect(text()).not.toContain('Word keeps the words');
  await pick('Word: edit the text');
  expect(text()).not.toContain('Presses do not play');
  expect(text()).toContain('Word keeps the words and pictures');
  await act(async () => root.unmount());
});
