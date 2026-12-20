// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const chat = vi.fn();
vi.mock('@/lib/agent/providers', () => ({
  makeProvider: () => ({ chat }),
  resolveProviderApiKey: (_id: string, key: string) => key || 'k',
  resolveProviderEndpoint: (_id: string, endpoint?: string) => ({ ok: true, endpoint }),
}));
vi.mock('@/lib/agent/utils/provider-models', () => ({ getProviderFastModel: () => 'fast-model' }));

import { POST } from '../route';

// QA pass 3 QA-09: a title model the upstream rejected made this route answer 500, 29 times in one dev log, for a title nobody needs
// to wait for. The route now tries the run's own model next and then answers with a title made from the request.

const body = (extra: Record<string, unknown> = {}) =>
  new Request('http://localhost/api/code-space/name-session', {
    method: 'POST',
    body: JSON.stringify({ query: 'fix the login redirect loop', providerId: 'openai', model: 'main-model', apiKey: 'k', ...extra }),
  }) as unknown as Parameters<typeof POST>[0];

beforeEach(() => {
  chat.mockReset();
});

describe('name-session', () => {
  it('uses the fast model for the title', async () => {
    chat.mockResolvedValueOnce('"Fix Login Loop"');
    const response = await POST(body());
    expect(await response.json()).toEqual({ name: 'Fix Login Loop' });
    expect(chat.mock.calls[0]![0].model).toBe('fast-model');
  });

  it('asks the run\'s own model when the fast model is rejected', async () => {
    chat.mockRejectedValueOnce(new Error('400 model not found')).mockResolvedValueOnce('Fix Login Redirect');
    const response = await POST(body());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'Fix Login Redirect' });
    expect(chat.mock.calls[1]![0].model).toBe('main-model');
  });

  it('answers with a title made from the request, not a 500, when no model can name it', async () => {
    chat.mockRejectedValue(new Error('400 rejected'));
    const response = await POST(body());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'Fix Login Redirect Loop', fallback: true });
  });

  it('answers 400 for a body that is not JSON', async () => {
    const response = await POST(new Request('http://localhost/x', { method: 'POST', body: 'nope' }) as unknown as Parameters<typeof POST>[0]);
    expect(response.status).toBe(400);
  });
});
