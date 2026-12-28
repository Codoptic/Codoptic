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

const pick = (label: string) => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label) as HTMLButtonElement;

describe('Tic look picker in settings', () => {
  it('shows the three faces, marks the one in use, and saves the chosen look', async () => {
    const act_ = vi.fn(async (_action: unknown) => ({ ok: true as const }));
    await act(async () => {
      root.render(<SettingsPanel tic={tic} settings={settings} live act={act_} onNewTic={() => undefined} />);
    });
    expect(pick('Orbit').getAttribute('aria-pressed')).toBe('true');
    expect(pick('Tick').getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelectorAll('svg.tic-face')).toHaveLength(3);

    await act(async () => { pick('Pip').click(); });
    expect(pick('Pip').getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const change = act_.mock.calls.map((call) => call[0] as { do: string; change?: Record<string, unknown> }).find((call) => call.do === 'settings');
    expect(change?.change?.look).toBe('pip');
  });
});
