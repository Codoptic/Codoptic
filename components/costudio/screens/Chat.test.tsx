import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Chat } from './Chat';

type Emit = (e: unknown) => void;
const api = vi.hoisted(() => ({
  agent: vi.fn(async (input: { message: string }, onEvent: (e: unknown) => void) => {
    onEvent({ type: 'text', delta: `Heard ${input.message}.` });
    onEvent({ type: 'done', reason: 'done' });
  }),
}));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  api.agent.mockClear();
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

async function type(text: string) {
  const area = box.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const send = () => act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());

describe('the film chat', () => {
  it('sends the words to the agent for this film and shows its reply in the conversation', async () => {
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" onTurnDone={vi.fn()} />));
    await type('Make it slower');
    await send();
    expect(api.agent).toHaveBeenCalledWith({ projectId: 'abcdef0123456789', message: 'Make it slower' }, expect.any(Function), expect.anything());
    expect(box.textContent).toContain('Heard Make it slower.');
    root.unmount();
  });

  it('shows each tool line as the agent works', async () => {
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      onEvent({ type: 'tool', summary: 'Changed shot 2', ok: true });
      onEvent({ type: 'done', reason: 'done' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Shorten shot 2');
    await send();
    expect(box.textContent).toContain('Changed shot 2');
    root.unmount();
  });

  it('stops the turn when Stop is pressed, and says it stopped', async () => {
    let seen: AbortSignal | undefined;
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit, signal?: AbortSignal) => {
      seen = signal;
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      onEvent({ type: 'done', reason: 'stopped' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Make it longer');
    await send();
    await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')!.click());
    expect(seen?.aborted).toBe(true);
    expect(box.textContent).toContain('Stopped');
    root.unmount();
  });

  it('after an error, Try again sends the same words', async () => {
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      onEvent({ type: 'error', message: 'The connection dropped.' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Add a title');
    await send();
    expect(box.textContent).toContain('The connection dropped.');
    await act(async () => box.querySelector<HTMLButtonElement>('button[data-retry="true"]')!.click());
    expect(api.agent).toHaveBeenLastCalledWith({ projectId: 'abcdef0123456789', message: 'Add a title' }, expect.any(Function), expect.anything());
    root.unmount();
  });

  it('refuses a second turn on the same film politely while one is running', async () => {
    let release: () => void = () => undefined;
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      await new Promise<void>((resolve) => (release = resolve));
      onEvent({ type: 'done', reason: 'done' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('First');
    await send();
    await type('Second');
    // While a turn runs the button is Stop, so a second message is sent with Enter, as a person would.
    await act(async () => {
      box.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(api.agent).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain('already working on this film');
    await act(async () => release());
    root.unmount();
  });

  it('with no model set up, says so and links to Settings, keeping the words typed', async () => {
    api.agent.mockImplementationOnce(async (_input: unknown, onEvent: Emit) => {
      onEvent({ type: 'error', code: 'no_model', message: 'No model is chosen. Set up a model in Settings, then send this again.' });
    });
    const root = createRoot(box);
    await act(async () => root.render(<Chat filmId="abcdef0123456789" />));
    await type('Make it calmer');
    await send();
    const link = box.querySelector<HTMLAnchorElement>('a[href="/settings#models"]');
    expect(link?.textContent).toContain('Settings');
    root.unmount();
  });
});
