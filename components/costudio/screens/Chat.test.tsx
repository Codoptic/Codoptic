import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Chat } from './Chat';

const api = vi.hoisted(() => ({
  agent: vi.fn(async (_id: string, message: string, _r: string, onEvent: (e: unknown) => void) => {
    onEvent({ type: 'text', delta: `Heard ${message}.` });
    onEvent({ type: 'done', reason: 'done' });
  }),
}));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

it('sends the words to the agent and shows its reply in the conversation', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<Chat filmId="f1" onTurnDone={vi.fn()} />));
  const box1 = box.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box1, 'Make it slower');
    box1.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
  expect(api.agent).toHaveBeenCalledWith('f1', 'Make it slower', expect.any(String), expect.any(Function), expect.anything());
  expect(box.textContent).toContain('Heard Make it slower.');
  root.unmount();
});
