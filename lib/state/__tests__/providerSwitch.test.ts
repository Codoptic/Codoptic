import { describe, expect, it } from 'vitest';
import { useDiagramStore } from '../store';

describe('switching provider', () => {
  it('never carries a typed key or address to another provider, and brings it back with its own', () => {
    const { setProvider } = useDiagramStore.getState();
    setProvider({ provider: 'openai', model: 'gpt-5.5', apiKey: 'typed-for-openai', endpoint: 'https://own.example' });
    setProvider({ provider: 'nvidia', model: 'moonshotai/kimi-k3.1-pro' });
    expect(useDiagramStore.getState().provider).toMatchObject({ provider: 'nvidia', apiKey: '' });
    expect(useDiagramStore.getState().provider.endpoint).toBeUndefined();
    setProvider({ provider: 'openai', model: 'gpt-5.5' });
    expect(useDiagramStore.getState().provider).toMatchObject({ apiKey: 'typed-for-openai', endpoint: 'https://own.example' });
  });
});
