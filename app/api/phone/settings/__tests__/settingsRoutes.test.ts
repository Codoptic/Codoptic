import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as alertsGet, POST as alertsPost } from '../alerts/route';
import { GET as keysGet, POST as keysPost } from '../keys/route';
import { GET as modelsGet, POST as modelsPost } from '../models/route';
import { GET as schedulesGet, POST as schedulesPost } from '../schedules/route';
import { GET as toolsGet, POST as toolsPost } from '../tools/route';
import { CONFIRMED_HEADER, GATE_HEADER, gateValue, PHONE_HEADER } from '@/lib/remote/gate';
import { savedKeysFile } from '@/lib/agent/providers/savedKeys';
import { phoneDefaults } from '@/lib/remote/settingsModels';

// Route tests never arm a timer, a scheduler, or a real alert connection.
vi.mock('@/lib/code-space/runtime/schedules/scheduler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/code-space/runtime/schedules/scheduler')>()),
  refreshScheduler: vi.fn(async () => undefined),
}));
vi.mock('@/lib/alerts/service', () => ({
  alertProblem: () => null,
  listen: () => undefined,
  phone: () => ({ stop: () => undefined }),
  watcher: () => ({ stop: () => undefined }),
  sendTestAlert: async () => 'sent',
}));

/** A key that would be easy to spot if it ever leaked: it must never appear in any response. */
const CANARY = 'sk-canary-never-returned-0123';
const APPROVED = 'phone-test-1';
let state = '';
const made: string[] = [];

beforeAll(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-phone-settings-'));
  made.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
  delete process.env.OPENAI_API_KEY;
});
afterAll(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A request as the gateway sends it from the phone: the gate, the phone's id, and a passkey confirmation only when given. */
function fromPhone(url: string, body?: unknown, confirmed?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin: 'https://phone.test', [GATE_HEADER]: gateValue(), [PHONE_HEADER]: APPROVED };
  if (confirmed) headers[CONFIRMED_HEADER] = encodeURIComponent(confirmed);
  return new Request(`https://phone.test${url}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
}
const notPhone = (url: string, method: 'GET' | 'POST' = 'GET') => new Request(`http://127.0.0.1${url}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
const id = (n: number) => `req-${n}-abcdefgh`;
const PAGES = ['models', 'keys', 'alerts', 'schedules', 'tools'] as const;

describe('every phone settings route refuses anything that is not the phone', () => {
  const handlers: Record<string, [(req: Request) => Promise<Response>, (req: Request) => Promise<Response>]> = {
    models: [modelsGet, modelsPost],
    keys: [keysGet, keysPost],
    alerts: [alertsGet, alertsPost],
    schedules: [schedulesGet, schedulesPost],
    tools: [toolsGet, toolsPost],
  };
  for (const page of PAGES) {
    it(`/${page}: GET and POST answer 403 phone_only without the gate`, async () => {
      const [get, post] = handlers[page]!;
      const read = await get(notPhone(`/api/phone/settings/${page}`));
      expect(read.status).toBe(403);
      expect(((await read.json()) as { error: { code: string } }).error.code).toBe('phone_only');
      const write = await post(notPhone(`/api/phone/settings/${page}`, 'POST'));
      expect(write.status).toBe(403);
    });
  }
});

describe('API keys: only written, never read back, and only after the passkey', () => {
  it('refuses a save that has no passkey confirmation, and writes nothing', async () => {
    const response = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(1), toolCallId: 'api-key', provider: 'openai', key: CANARY }));
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('confirm');
    expect(existsSync(savedKeysFile())).toBe(false);
  });

  it('refuses a save confirmed for some other request', async () => {
    const response = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(2), toolCallId: 'api-key', provider: 'openai', key: CANARY }, 'full-access'));
    expect(response.status).toBe(403);
  });

  it('refuses a removal without the passkey', async () => {
    const response = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(3), toolCallId: 'api-key', provider: 'openai', remove: true }));
    expect(response.status).toBe(403);
  });

  it('saves with the passkey, keeps the file private, and never returns the key', async () => {
    const response = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(4), toolCallId: 'api-key', provider: 'openai', key: CANARY }, 'api-key'));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(CANARY);
    expect(statSync(savedKeysFile()).mode & 0o777).toBe(0o600);
    const listed = await (await keysGet(fromPhone('/api/phone/settings/keys'))).text();
    expect(listed).not.toContain(CANARY);
    expect(listed).toMatch(/"id":"openai","state":"saved"/);
  });

  it('answers a bad key without repeating it', async () => {
    const response = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(5), toolCallId: 'api-key', provider: 'openai', key: `${CANARY} extra` }, 'api-key'));
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(CANARY);
  });

  it('refuses an unknown provider, an extra field, and a key longer than 500 characters', async () => {
    expect((await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(6), toolCallId: 'api-key', provider: 'not-a-service', key: CANARY }, 'api-key'))).status).toBe(400);
    expect((await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(7), toolCallId: 'api-key', provider: 'openai', key: CANARY, endpoint: 'https://example.test' }, 'api-key'))).status).toBe(400);
    const long = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(8), toolCallId: 'api-key', provider: 'openai', key: 'a'.repeat(501) }, 'api-key'));
    expect(long.status).toBe(400);
    expect(await long.text()).not.toContain('aaaaaaaa');
  });

  it('removes the saved key with the passkey', async () => {
    const response = await keysPost(fromPhone('/api/phone/settings/keys', { requestId: id(9), toolCallId: 'api-key', provider: 'openai', remove: true }, 'api-key'));
    expect(response.status).toBe(200);
    expect(await (await keysGet(fromPhone('/api/phone/settings/keys'))).text()).not.toMatch(/"id":"openai","state":"saved"/);
  });
});

describe('models', () => {
  it('refuses a model the phone may not use, and saves an allowed one for new sessions', async () => {
    expect((await modelsPost(fromPhone('/api/phone/settings/models', { requestId: id(10), model: 'gpt-unknown', thinking: true }))).status).toBe(400);
    const saved = await modelsPost(fromPhone('/api/phone/settings/models', { requestId: id(11), model: '', thinking: true }));
    expect(saved.status).toBe(200);
    expect(phoneDefaults()).toEqual({ model: '', effort: 'medium' });
  });
});

describe('alerts', () => {
  it('refuses a secret with a line break, and an email alert with no address', async () => {
    expect((await alertsPost(fromPhone('/api/phone/settings/alerts', { requestId: id(12), do: 'save', settings: {}, smtpPassword: 'line\nbreak' }))).status).toBe(400);
    const emailOn = { delaySeconds: 60, minRunMinutes: 2, email: { enabled: true, to: '' }, ntfy: { enabled: false } };
    const response = await alertsPost(fromPhone('/api/phone/settings/alerts', { requestId: id(13), do: 'save', settings: emailOn }, 'alert-address'));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { said: string }).said).toMatch(/address/);
  });

  it('needs the passkey to change where alerts go or who may answer, and not for which events', async () => {
    const save = async (n: number, settings: object, more: object = {}, confirmed?: string) => (await alertsPost(fromPhone('/api/phone/settings/alerts', { requestId: id(n), do: 'save', settings, ...more }, confirmed))).status;
    const mine = { email: { enabled: true, to: 'me@example.com', replies: false } };
    expect(await save(30, mine)).toBe(403);
    expect(await save(31, mine, {}, 'api-key')).toBe(403);
    expect(await save(32, mine, {}, 'alert-address')).toBe(200);
    expect(await save(33, { email: { ...mine.email, events: { finished: false } } })).toBe(200);
    expect(await save(34, { email: { ...mine.email, to: 'other@example.com' } })).toBe(403);
    expect(await save(35, { email: { ...mine.email, replies: true } })).toBe(403);
    expect(await save(36, { ...mine, ntfy: { topic: 'a'.repeat(30) } })).toBe(403);
    expect(await save(37, mine, { smtpPassword: 'pw' })).toBe(403);
    expect(await save(38, { email: { ...mine.email, enabled: false } })).toBe(200);
  });

  it('shows whether a secret is set, never the secret', async () => {
    const text = await (await alertsGet(fromPhone('/api/phone/settings/alerts'))).text();
    expect(text).not.toMatch(/smtpPassword"\s*:\s*"/);
    expect(text).not.toMatch(/ntfyToken"\s*:\s*"/);
  });
});

describe('schedules and tools refuse what must be set on the Mac', () => {
  it('refuses a schedule in a project the phone does not have', async () => {
    const response = await schedulesPost(fromPhone('/api/phone/settings/schedules', { requestId: id(14), do: 'create', input: { name: 'Nightly', project: 'ffffffffffffffff', prompt: 'Check', mode: 'ask', timing: { kind: 'daily', time: '09:00' }, onlyWhenChanged: false, enabled: true } }));
    expect(response.status).toBe(409);
  });

  it('refuses a bad timing and an unknown field', async () => {
    expect((await schedulesPost(fromPhone('/api/phone/settings/schedules', { requestId: id(15), do: 'create', input: { name: 'x', project: 'p', prompt: 'x', mode: 'ask', timing: { kind: 'daily', time: '9am' }, onlyWhenChanged: false, enabled: true } }))).status).toBe(400);
    expect((await schedulesPost(fromPhone('/api/phone/settings/schedules', { requestId: id(16), do: 'create', input: { name: 'x', project: 'p', prompt: 'x', mode: 'ask', timing: { kind: 'daily', time: '09:00' }, onlyWhenChanged: false, enabled: true, apiKey: CANARY } }))).status).toBe(400);
  });

  it('will not turn on a plugin or approve a skill from the phone', async () => {
    const plugin = await toolsPost(fromPhone('/api/phone/settings/tools', { requestId: id(17), do: 'plugin', project: null, name: 'some-plugin', on: true }));
    expect(plugin.status).toBe(403);
    expect(((await plugin.json()) as { code: string }).code).toBe('at_mac');
    const skill = await toolsPost(fromPhone('/api/phone/settings/tools', { requestId: id(18), do: 'skill', project: null, name: 'some-skill', decision: 'approve' }));
    expect(skill.status).toBe(403);
  });
});
