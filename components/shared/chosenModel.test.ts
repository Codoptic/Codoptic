import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A page opened directly: nothing has read the saved choice yet. */
async function freshPage(saved?: object) {
  vi.resetModules();
  localStorage.clear();
  if (saved) localStorage.setItem('codoptic:ui-preferences:v1', JSON.stringify({ provider: saved }));
  return { ...(await import('./chosenModel')), ...(await import('@/lib/state/store')) };
}

describe('the model a request is sent with', () => {
  beforeEach(() => localStorage.clear());

  it('is the saved choice on a page opened directly, not the default', async () => {
    const { chosenModel } = await freshPage({ provider: 'nvidia', model: 'nvidia/picked' });
    expect(chosenModel()).toMatchObject({ providerId: 'nvidia', model: 'nvidia/picked' });
  });

  it('is the choice just made, not the one saved before it', async () => {
    const { chosenModel, useDiagramStore } = await freshPage({ provider: 'nvidia', model: 'nvidia/old' });
    useDiagramStore.getState().setProvider({ provider: 'openai', model: 'new-model' });
    localStorage.setItem('codoptic:ui-preferences:v1', JSON.stringify({ provider: { provider: 'nvidia', model: 'nvidia/old' } }));
    expect(chosenModel()).toMatchObject({ providerId: 'openai', model: 'new-model' });
  });

  it('is the default when nothing was picked', async () => {
    const { chosenModel } = await freshPage();
    expect(chosenModel().providerId).toBe('freerouter');
    expect(chosenModel().model).not.toBe('');
  });

  it('sends a local model with its own address', async () => {
    const { chosenModel } = await freshPage({ provider: 'local', model: '', localModelName: 'qwen', localBaseUrl: 'http://127.0.0.1:11434/v1' });
    expect(chosenModel()).toMatchObject({ providerId: 'local', model: 'qwen', endpoint: 'http://127.0.0.1:11434/v1' });
  });
});
