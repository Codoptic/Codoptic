import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDiagramStore } from '@/lib/state/store';
import { ModelPicker } from '../ModelPicker';
import { shortModelName } from '@/lib/models/names';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let box: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  box?.remove();
  vi.unstubAllGlobals();
});

describe('ModelPicker', () => {
  it('says a model by its own name', () => {
    expect(shortModelName('nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b')).toBe('nemotron-3.5-super-vl-120b-a12b');
    expect(shortModelName('tokenharbor/deepseek-v4.1-flash:free')).toBe('deepseek-v4.1-flash');
    expect(shortModelName('fr-code')).toBe('Automatic, for code');
  });

  it('lists only providers that have a key, and switches provider and model together', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ providers: ['freerouter', 'nvidia'] }))));
    useDiagramStore.getState().setProvider({ provider: 'freerouter', model: 'fr-code' });
    box = document.body.appendChild(document.createElement('div'));
    root = createRoot(box);
    await act(async () => root!.render(<ModelPicker locked={false} onMore={() => undefined} />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    act(() => box!.querySelector('button')!.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    expect(items.some((item) => item.textContent?.includes('OpenAI'))).toBe(false);
    act(() => items.find((item) => item.textContent?.includes('kimi-k3.1-pro'))!.click());
    expect(useDiagramStore.getState().provider).toMatchObject({ provider: 'nvidia', model: 'moonshotai/kimi-k3.1-pro' });
  });
});
