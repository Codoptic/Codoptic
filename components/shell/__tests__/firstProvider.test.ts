import { beforeEach, describe, expect, it, vi } from 'vitest';
import { firstProvider } from '../firstProvider';

const ready = (...ids: string[]) => ids.map((id) => ({ id, label: id }));

describe('the provider somebody who chose none starts with', () => {
  beforeEach(() => { localStorage.clear(); vi.resetModules(); });

  it('is the server\u2019s default when it has a key, else one that has', () => {
    expect(firstProvider({ providers: ready('freerouter', 'nvidia'), defaultProvider: 'freerouter' })).toBe('freerouter');
    expect(firstProvider({ providers: ready('nvidia'), defaultProvider: 'freerouter' })).toBe('nvidia');
    expect(firstProvider({ providers: ready('openai', 'nvidia'), defaultProvider: 'nvidia' })).toBe('nvidia');
    for (const nothing of [{ providers: [], defaultProvider: 'freerouter' }, null, { error: 'no' }, 'x']) expect(firstProvider(nothing)).toBeNull();
  });

  it('is used, and not saved; a choice made or saved is never replaced', async () => {
    let { useDiagramStore } = await import('@/lib/state/store');
    useDiagramStore.getState().startWithProvider('nvidia');
    expect(useDiagramStore.getState().provider).toMatchObject({ provider: 'nvidia', apiKey: '' });
    expect(useDiagramStore.getState().provider.model).not.toBe('');
    expect(JSON.stringify({ ...localStorage })).not.toContain('nvidia');
    vi.resetModules();
    ({ useDiagramStore } = await import('@/lib/state/store'));
    useDiagramStore.getState().setProvider({ provider: 'openai', model: 'gpt-5.5' });
    useDiagramStore.getState().startWithProvider('nvidia');
    expect(useDiagramStore.getState().provider.provider).toBe('openai');
  });
});
