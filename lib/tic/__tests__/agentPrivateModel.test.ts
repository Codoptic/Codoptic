import { describe, expect, it, vi } from 'vitest';
import { NoLocalModel, ticModel } from '../model';

describe('a private agent run uses only the model on this Mac', () => {
  it('refuses, and never calls the cloud model, when the local model is not running', async () => {
    const cloud = vi.fn(() => ({ id: 'freerouter' as const, model: 'm', apiKey: 'k' }));
    const model = ticModel({ local: async () => null, cloud });
    const attempt = model([{ role: 'user', content: 'send the numbers' }], [], { private: true });
    await expect(attempt).rejects.toBeInstanceOf(NoLocalModel);
    await expect(attempt).rejects.toThrow(/model on this Mac/);
    expect(cloud).not.toHaveBeenCalled();
  });

  it('refuses a local session whose address is not this Mac', async () => {
    const model = ticModel({ local: async () => ({ id: 'local', model: 'm', endpoint: 'https://example.com/v1', apiKey: '', thinking: false }), cloud: () => ({ id: 'freerouter' as const, model: 'm', apiKey: 'k' }) });
    await expect(model([{ role: 'user', content: 'x' }], [], { private: true })).rejects.toBeInstanceOf(NoLocalModel);
  });
});
