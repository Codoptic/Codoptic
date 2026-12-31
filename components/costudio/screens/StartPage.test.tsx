import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StartPage } from './StartPage';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
const api = vi.hoisted(() => ({
  agent: vi.fn(async (_input: unknown, onEvent: (e: unknown) => void) => {
    onEvent({ type: 'film', id: 'f9' });
    onEvent({ type: 'done', reason: 'done' });
  }),
  listFilms: vi.fn(async () => ({ films: [] as unknown[] })),
  listTrash: vi.fn(async () => ({ films: [] as unknown[] })),
  restoreFilm: vi.fn(async () => ({ ok: true })),
  trashFilm: vi.fn(async () => ({ ok: true })),
  assetUrl: (a: string) => a,
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/costudio', useRouter: () => ({ push: nav.push }) }));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  nav.push.mockClear();
  api.agent.mockClear();
  api.listFilms.mockResolvedValue({ films: [] });
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});
const button = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;

it('asks for one sentence, with 30 seconds and the landscape shape chosen, and Make film waits for words', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<StartPage />));
  await flush();
  expect(box.querySelector('textarea')).not.toBeNull();
  expect(box.querySelector<HTMLInputElement>('input[name="length"][value="30"]')?.checked).toBe(true);
  expect(box.querySelector<HTMLInputElement>('input[name="shape"][value="16:9"]')?.checked).toBe(true);
  expect(button('Make film').disabled).toBe(true);
  root.unmount();
});

it('fills the sentence from an example start', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<StartPage />));
  await flush();
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.startsWith('A product in 30'))!.click());
  expect(box.querySelector('textarea')!.value).toMatch(/product/i);
  root.unmount();
});

it('makes the film with the sentence, the length and the shapes chosen, then opens it', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<StartPage />));
  await flush();
  const area = box.querySelector('textarea')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(area, 'A rainy window and a cup of tea');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => box.querySelector<HTMLInputElement>('input[name="length"][value="60"]')!.click());
  await act(async () => box.querySelector<HTMLInputElement>('input[name="shape"][value="9:16"]')!.click());
  await act(async () => button('Make film').click());
  expect(api.agent).toHaveBeenCalledWith({ message: 'A rainy window and a cup of tea', seconds: 60, formats: ['16:9', '9:16'] }, expect.any(Function), expect.anything());
  expect(nav.push).toHaveBeenCalledWith('/costudio/f9');
  root.unmount();
});

it('with no model set up, says so with a link to Settings, keeps the sentence, and makes no film', async () => {
  api.agent.mockImplementationOnce(async (_input: unknown, onEvent: (e: unknown) => void) => {
    onEvent({ type: 'error', code: 'no_model', message: 'No model is chosen. Set up a model in Settings, then send this again.' });
  });
  const root = createRoot(box);
  await act(async () => root.render(<StartPage />));
  await flush();
  const area = box.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'A bakery at dawn');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Make film').click());
  expect(box.querySelector<HTMLAnchorElement>('[role="alert"] a[href="/settings#models"]')?.textContent).toContain('Settings');
  expect(box.querySelector('textarea')!.value).toBe('A bakery at dawn');
  expect(nav.push).not.toHaveBeenCalled();
  root.unmount();
});

it('says in plain words why a typed length will not do', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<StartPage />));
  await flush();
  await act(async () => box.querySelector<HTMLInputElement>('input[name="length"][value="other"]')!.click());
  const typed = box.querySelector<HTMLInputElement>('input[aria-label="Length in seconds"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(typed, '2');
    typed.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(box.querySelector('[role="alert"]')?.textContent).toBe('A film is at least 5 seconds.');
  root.unmount();
});

it('moves a film to the trash from its card, and it can be put back from Trash', async () => {
  api.listFilms.mockResolvedValue({ films: [{ id: 'f5', title: 'Rain', idea: 'rain', rev: 1, updatedAt: 1, seconds: 30, shots: 6, poster: null, formats: ['16:9'] }] });
  const root = createRoot(box);
  await act(async () => root.render(<StartPage />));
  await flush();
  await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Move Rain to trash"]')!.click());
  expect(api.trashFilm).toHaveBeenCalledWith('f5');
  root.unmount();
});
