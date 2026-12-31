// @vitest-environment node
/** Background work on the fast model goes on with the main one when the fast one cannot be had. Private words never do. */
import { beforeEach, expect, it, vi } from 'vitest';
import { chatTurnWithToolsStream, type ProviderSession } from '@/lib/agent/providers';
import { inBackground, ticModel } from '../model';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithToolsStream: vi.fn() }));
const stream = vi.mocked(chatTurnWithToolsStream);
const cloud = (background: boolean): ProviderSession => ({ id: 'freerouter', model: background ? 'fast' : 'main', apiKey: '' });
const missing = () => Object.assign(new Error('404'), { status: 404, code: 'model_not_entitled' });
const facts = (secret: boolean) => ({ private: secret }) as never;
let used: string[] = [];

beforeEach(() => {
  used = [];
  stream.mockReset();
  stream.mockImplementation(async function* (session: ProviderSession) {
    used.push(session.model);
    if (session.model !== 'main') throw missing();
    yield { type: 'final', turn: { text: 'Done.', toolCalls: [] } };
  } as never);
});

it('goes on with the main model', async () => {
  const model = ticModel({ local: async () => null, cloud });
  await expect(inBackground(() => model([], [], facts(false)))).resolves.toMatchObject({ text: 'Done.' });
  expect(used).toEqual(['fast', 'main']);
});

it('never sends private words to it', async () => {
  const model = ticModel({ local: async () => ({ id: 'local', model: 'mac', endpoint: 'http://127.0.0.1:1/v1', apiKey: '' }), cloud });
  await expect(inBackground(() => model([], [], facts(true)))).rejects.toMatchObject({ status: 404 });
  expect(new Set(used)).toEqual(new Set(['mac']));
});
