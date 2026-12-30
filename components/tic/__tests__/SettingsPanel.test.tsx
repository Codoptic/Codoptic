// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from '../SettingsPanel';
import type { TicSettings } from '@/lib/tic/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tic = { id: 'tic_1', name: 'Tic', colour: 'blue' as const, about: '', createdAt: 1 };
const settings: TicSettings = { briefAt: null, checkin: null, quiet: { from: '21:00', to: '07:00' }, watches: [] };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('Tic settings actions', () => {
  it('puts Add another Tic on an icon and keeps Save changes as words', async () => {
    const onNewTic = vi.fn();
    await act(async () => {
      root.render(<SettingsPanel tic={tic} settings={settings} live act={async () => ({ ok: true as const })} onNewTic={onNewTic} />);
    });
    const add = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Add another Tic' || button.textContent?.trim() === 'Add another Tic');
    expect(add).toBeTruthy();
    expect(add?.getAttribute('aria-label')).toBe('Add another Tic');
    expect(add?.textContent?.trim()).toBe('');
    expect(container.textContent).toContain('Save changes');
    await act(async () => { add!.click(); });
    expect(onNewTic).toHaveBeenCalledTimes(1);
  });

  const setText = (el: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const submit = async () => { await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); };
  const nameInput = () => container.querySelector<HTMLInputElement>('input[maxlength="40"]')!;

  it('says Saved after a save, and clears it on the next edit', async () => {
    await act(async () => { root.render(<SettingsPanel tic={tic} settings={settings} live act={async () => ({ ok: true as const })} onNewTic={() => undefined} />); });
    await submit();
    expect(container.textContent).toContain('Saved.');
    await act(async () => { setText(nameInput(), 'Tic two'); });
    expect(container.textContent).not.toContain('Saved.');
  });

  it('says which part was saved when the name saved but the settings did not', async () => {
    const act1 = vi.fn(async (action: { do: string }) => (action.do === 'saveTic' ? { ok: true as const } : { ok: false as const, error: 'Could not reach Tic.' }));
    await act(async () => { root.render(<SettingsPanel tic={tic} settings={settings} live act={act1 as never} onNewTic={() => undefined} />); });
    await submit();
    expect(container.textContent).toContain('Name, colour and how Tic behaves were saved.');
    expect(container.textContent).toContain('Could not reach Tic.');
    expect(container.textContent).not.toContain('Saved.');
  });
});
