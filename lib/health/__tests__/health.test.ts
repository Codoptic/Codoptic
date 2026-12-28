import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertSettingsSchema, type AlertSettings, type MailAccount } from '@/lib/alerts/settings';
import { CodeSpaceStoreError } from '@/lib/code-space/runtime/serverStore';
import { checkEmailSignIn, checkNtfy, type EmailDeps, type NtfyDeps } from '../alerts';
import { checkProviders, classifyProviderError, PROBE_TIMEOUT_MS, type ProbeInput, type ProviderDeps } from '../providers';
import { checkDisk, checkGit, checkNodeVersion, checkSandbox, checkStorage, nodeSupportsSqlite } from '../system';
import { buildReport, withoutAddresses, worstStatus, type HealthResult } from '../types';

const SECRET = 'sk-test-SECRET-1234567890';

describe('node version', () => {
  it('accepts the first releases with the built-in database unflagged', () => {
    expect(nodeSupportsSqlite('v24.11.1')).toBe(true);
    expect(nodeSupportsSqlite('v23.4.0')).toBe(true);
    expect(nodeSupportsSqlite('v22.13.0')).toBe(true);
    expect(nodeSupportsSqlite('v22.12.0')).toBe(false);
    expect(nodeSupportsSqlite('v20.18.0')).toBe(false);
    expect(nodeSupportsSqlite('v23.3.0')).toBe(false);
  });

  it('fails with one plain fix on an old Node', () => {
    const result = checkNodeVersion('v20.18.0');
    expect(result.status).toBe('failed');
    expect(result.fix).toMatch(/Install Node 22.13/);
  });
});

describe('run storage', () => {
  let folder = '';
  beforeEach(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'health-storage-'));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('passes when the store reads and the folder accepts a write', async () => {
    const result = await checkStorage({ readStore: async () => ({}), status: () => ({ backend: 'sqlite', databasePath: '', legacyPath: '', notice: null }), folder });
    expect(result.status).toBe('ok');
    expect(result.fix).toBeNull();
  });

  it('warns and says what to do while the old JSON file is still in use', async () => {
    const result = await checkStorage({
      readStore: async () => ({}),
      status: () => ({ backend: 'legacy-json', databasePath: '', legacyPath: '', notice: 'The old run file is still in use.' }),
      folder,
    });
    expect(result.status).toBe('warning');
    expect(result.found).toBe('The old run file is still in use.');
    expect(result.fix).toMatch(/restart Codoptic/i);
  });

  it('fails with the fix for a full disk', async () => {
    const result = await checkStorage({
      readStore: async () => {
        throw new CodeSpaceStoreError('disk_full', 'The disk is full.');
      },
      status: () => ({ backend: 'sqlite', databasePath: '', legacyPath: '', notice: null }),
      folder,
    });
    expect(result.status).toBe('failed');
    expect(result.found).toBe('The disk is full.');
    expect(result.fix).toMatch(/Free some disk space/);
  });

  it('fails when the folder is not writable, even though the store reads', async () => {
    const result = await checkStorage({
      readStore: async () => ({}),
      status: () => ({ backend: 'sqlite', databasePath: '', legacyPath: '', notice: null }),
      folder: path.join(folder, 'missing', 'deeper'),
    });
    expect(result.status).toBe('failed');
  });
});

describe('git, sandbox and disk', () => {
  it('passes when git answers and fails with an install fix when it does not', async () => {
    expect((await checkGit({ version: async () => 'git version 2.45.0' })).status).toBe('ok');
    const missing = await checkGit({ version: async () => { throw new Error('ENOENT'); } });
    expect(missing.status).toBe('failed');
    expect(missing.fix).toMatch(/Install Git/);
  });

  it('reports an inactive sandbox as a warning with its own summary', () => {
    const result = checkSandbox({ active: false, mode: 'on', platform: 'linux', summary: 'Shell sandbox: not running.' });
    expect(result.status).toBe('warning');
    expect(result.found).toBe('Shell sandbox: not running.');
  });

  it('reports an active sandbox as ok', () => {
    expect(checkSandbox({ active: true, mode: 'on', platform: 'darwin', summary: 'Shell sandbox: on.' }).status).toBe('ok');
  });

  it('grades free disk space by thresholds', async () => {
    const gib = 1024 ** 3;
    const at = (free: number) => checkDisk({ freeBytes: async () => free, folder: '/' });
    expect((await at(10 * gib)).status).toBe('ok');
    expect((await at(1 * gib)).status).toBe('warning');
    expect((await at(gib / 4)).status).toBe('failed');
  });
});

describe('provider error classification', () => {
  it('sorts failures by their HTTP status', () => {
    expect(classifyProviderError({ status: 401 })).toBe('bad_key');
    expect(classifyProviderError({ status: 403 })).toBe('bad_key');
    expect(classifyProviderError({ status: 429 })).toBe('no_quota');
    expect(classifyProviderError({ status: 404 })).toBe('unknown_model');
    expect(classifyProviderError({ status: 400, message: 'The model `x` does not exist' })).toBe('unknown_model');
    expect(classifyProviderError({ status: 400, message: 'max_tokens is too large' })).toBe('other');
    expect(classifyProviderError({ status: 500, message: 'server error' })).toBe('other');
  });

  it('sorts connection failures and timeouts', () => {
    expect(classifyProviderError(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }))).toBe('unreachable');
    expect(classifyProviderError({ message: 'connect ECONNREFUSED', code: 'ECONNREFUSED' })).toBe('unreachable');
    expect(classifyProviderError({ name: 'TimeoutError' })).toBe('slow');
    expect(classifyProviderError({ name: 'APIConnectionTimeoutError' })).toBe('slow');
    expect(classifyProviderError(new Error('something else'))).toBe('other');
  });
});

describe('model providers', () => {
  const now = (values: number[]) => {
    let index = 0;
    return () => values[Math.min(index++, values.length - 1)]!;
  };

  function depsFor(keys: Record<string, string>, overrides: Partial<ProviderDeps> = {}): ProviderDeps {
    return {
      env: { ...keys },
      keyFor: (id) => keys[id] ?? '',
      endpointFor: () => ({ ok: true }),
      modelFor: () => 'test-model',
      probe: async () => undefined,
      now: now([0, 100]),
      ...overrides,
    } as ProviderDeps;
  }

  it('asks for a key when no provider is set up, and sends no request', async () => {
    const probe = vi.fn();
    const results = await checkProviders(depsFor({}, { probe }));
    expect(results).toHaveLength(1);
    expect(results[0]!.status).toBe('warning');
    expect(probe).not.toHaveBeenCalled();
  });

  it('checks only the providers that have a key, with one real request each', async () => {
    const probe = vi.fn(async (_input: ProbeInput) => undefined);
    const results = await checkProviders(depsFor({ openai: SECRET, mistral: SECRET }, { probe }));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(results.map((result) => result.id).sort()).toEqual(['provider:mistral', 'provider:openai']);
    expect(results.every((result) => result.status === 'ok')).toBe(true);
  });

  it('names a bad key by its variable, and never prints the key', async () => {
    const probe = async () => {
      throw Object.assign(new Error(`Incorrect API key ${SECRET} at https://api.openai.com/v1/chat`), { status: 401 });
    };
    const [result] = await checkProviders(depsFor({ openai: SECRET }, { probe }));
    expect(result!.status).toBe('failed');
    expect(result!.found).toMatch(/refused the key/);
    expect(result!.fix).toMatch(/OPENAI_API_KEY/);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('warns about quota, and fails an unknown model with the variable to change', async () => {
    const quota = await checkProviders(depsFor({ openai: SECRET }, { probe: async () => { throw Object.assign(new Error('rate'), { status: 429 }); } }));
    expect(quota[0]!.status).toBe('warning');
    expect(quota[0]!.found).toMatch(/quota/);
    const model = await checkProviders(depsFor({ openai: SECRET }, { probe: async () => { throw Object.assign(new Error('nope'), { status: 404 }); } }));
    expect(model[0]!.status).toBe('failed');
    expect(model[0]!.found).toMatch(/does not know the model test-model/);
  });

  it('times out a silent provider as slow, as a warning', async () => {
    vi.useFakeTimers();
    try {
      const probe = (input: ProbeInput) =>
        new Promise<void>((_resolve, reject) => {
          input.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      const pending = checkProviders(depsFor({ openai: SECRET }, { probe }));
      await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS + 1);
      const [result] = await pending;
      expect(result!.status).toBe('warning');
      expect(result!.found).toMatch(/did not answer within 20 seconds/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('warns when a provider answers, but slowly', async () => {
    const [result] = await checkProviders(depsFor({ openai: SECRET }, { now: now([0, 7_500]) }));
    expect(result!.status).toBe('warning');
    expect(result!.found).toMatch(/took 7.5 seconds/);
  });

  it('removes any address or key an error message carries', async () => {
    const probe = async () => {
      throw Object.assign(new Error(`unexpected ${SECRET} from https://internal.example.test/private`), { status: 500 });
    };
    const [result] = await checkProviders(depsFor({ openai: SECRET }, { probe }));
    expect(result!.status).toBe('failed');
    expect(result!.found).not.toContain(SECRET);
    expect(result!.found).not.toContain('internal.example.test');
    expect(result!.found).toContain('[address]');
  });
});

describe('email sign-in', () => {
  const account: MailAccount = { host: 'smtp.example.test', port: 465, user: 'alerts@example.test', password: 'pw', imapHost: 'imap.example.test', imapPort: 993 };
  const settingsWith = (email: Record<string, unknown>): AlertSettings => AlertSettingsSchema.parse({ email });

  function emailDeps(settings: AlertSettings, verify: EmailDeps['verify'], hasAccount = true): EmailDeps {
    return {
      settings: async () => settings,
      secrets: async () => ({ smtpPassword: 'pw' }),
      account: () => (hasAccount ? account : null),
      verify,
    };
  }

  it('does not check the mailbox while email alerts are off', async () => {
    const verify = vi.fn();
    const result = await checkEmailSignIn(emailDeps(settingsWith({ enabled: false }), verify));
    expect(result.status).toBe('ok');
    expect(verify).not.toHaveBeenCalled();
  });

  it('passes on a verified sign-in and never calls a send', async () => {
    const verify = vi.fn(async () => undefined);
    const result = await checkEmailSignIn(emailDeps(settingsWith({ enabled: true, to: 'owner@example.test' }), verify));
    expect(result.status).toBe('ok');
    expect(result.found).toMatch(/No message was sent/);
    expect(verify).toHaveBeenCalledWith(account);
    expect(JSON.stringify(result)).not.toContain('example.test');
  });

  it('fails a refused sign-in with a fix, and an unreachable server separately', async () => {
    const refused = await checkEmailSignIn(emailDeps(settingsWith({ enabled: true }), async () => { throw Object.assign(new Error('535 auth failed'), { code: 'EAUTH' }); }));
    expect(refused.status).toBe('failed');
    expect(refused.found).toMatch(/refused the sign-in/);
    const down = await checkEmailSignIn(emailDeps(settingsWith({ enabled: true }), async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); }));
    expect(down.found).toMatch(/Could not reach the mail server/);
  });

  it('fails when alerts are on but no mailbox is set up', async () => {
    const result = await checkEmailSignIn(emailDeps(settingsWith({ enabled: true }), vi.fn(), false));
    expect(result.status).toBe('failed');
    expect(result.fix).toMatch(/TIC_EMAIL_ADDRESS/);
  });
});

describe('ntfy server', () => {
  const settingsWith = (ntfy: Record<string, unknown>): AlertSettings => AlertSettingsSchema.parse({ ntfy });

  function ntfyDeps(settings: AlertSettings, fetchImpl: NtfyDeps['fetch']): NtfyDeps {
    return { settings: async () => settings, fetch: fetchImpl };
  }

  it('does not contact ntfy while phone alerts are off', async () => {
    const fetchImpl = vi.fn();
    expect((await checkNtfy(ntfyDeps(settingsWith({ enabled: false }), fetchImpl))).status).toBe('ok');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('asks the health endpoint with GET and never posts a message', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: unknown) => new Response(JSON.stringify({ healthy: true }), { status: 200 }));
    const result = await checkNtfy(ntfyDeps(settingsWith({ enabled: true, topic: 'private-topic-1234567890-abcdef' }), fetchImpl));
    expect(result.status).toBe('ok');
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, { redirect: string }];
    expect(url).toMatch(/\/v1\/health$/);
    expect(init.redirect).toBe('error');
    expect(JSON.stringify(result)).not.toContain('private-topic-1234567890-abcdef');
  });

  it('fails a server that answers with an error status or cannot be reached', async () => {
    const bad = await checkNtfy(ntfyDeps(settingsWith({ enabled: true }), async () => new Response('no', { status: 503 })));
    expect(bad.status).toBe('failed');
    expect(bad.found).toMatch(/HTTP 503/);
    const down = await checkNtfy(ntfyDeps(settingsWith({ enabled: true }), async () => { throw new TypeError('fetch failed'); }));
    expect(down.status).toBe('failed');
    expect(down.found).toMatch(/Could not reach/);
  });
});

describe('report helpers', () => {
  const result = (status: HealthResult['status']): HealthResult => ({ id: status, name: status, status, found: '', fix: null });

  it('takes the worst status across results', () => {
    expect(worstStatus([result('ok'), result('warning')])).toBe('warning');
    expect(worstStatus([result('warning'), result('failed'), result('ok')])).toBe('failed');
    expect(worstStatus([])).toBe('ok');
    expect(buildReport([result('ok')]).overall).toBe('ok');
  });

  it('replaces web addresses and email addresses', () => {
    expect(withoutAddresses('see https://ntfy.sh/abc and mail owner@example.com')).toBe('see [address] and mail [address]');
  });
});
