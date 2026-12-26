import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addLogin, keychain, listLogins, loginsFor, passwordOf, removeLogin, siteFor } from '../logins';

let dir: string;
const calls: Array<{ args: string[]; input?: string }> = [];
const kept = new Map<string, string>();
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'cl-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  calls.length = 0;
  kept.clear();
  vi.spyOn(keychain, 'run').mockImplementation(async (args, input) => {
    calls.push({ args, input });
    if (args[0] === '-i') { const m = / -a (\S+) -w (\S+)\n$/.exec(input!)!; kept.set(m[1]!, m[2]!); return ''; }
    const id = args[args.indexOf('-a') + 1]!;
    if (args[0] === 'delete-generic-password') { kept.delete(id); return ''; }
    return `${kept.get(id) ?? ''}\n`;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('saved sign-ins', () => {
  it('keeps the password in the Keychain only, and never in a command others can read', async () => {
    const odd = 'pa"ss \\ wörd\n-w x';
    const login = await addLogin('example.com', 'mia', odd);
    expect(await passwordOf(login)).toBe(odd);
    expect(readFileSync(path.join(dir, 'browser', 'logins.json'), 'utf8')).not.toContain('ss');
    expect(JSON.stringify(calls.map((call) => call.args))).not.toContain(Buffer.from(odd).toString('base64url'));
    expect(calls[0]!.input!.trim().split('\n')).toHaveLength(1);
  });

  it('belongs to one exact address', async () => {
    await addLogin('https://example.com/login?x=1', 'mia', 'p');
    expect(loginsFor('https://example.com/other')).toHaveLength(1);
    for (const other of ['https://www.example.com/', 'https://example.com.evil.test/', 'http://example.com/', 'https://example.com:8443/', 'https://evil.test/?https://example.com']) expect(loginsFor(other), other).toHaveLength(0);
  });

  it('takes no address without a secure line, except on this Mac', () => {
    expect(siteFor('http://example.com')).toBeNull();
    expect(siteFor('javascript:alert(1)')).toBeNull();
    expect(siteFor('http://localhost:3000/a')).toBe('http://localhost:3000');
    expect(siteFor('http://localhost.evil.test/')).toBeNull();
  });

  it('replaces the password of the same user, and removes both parts', async () => {
    const first = await addLogin('example.com', 'mia', 'old');
    const again = await addLogin('example.com', 'mia', 'new');
    expect(again.id).toBe(first.id);
    expect(await passwordOf(first)).toBe('new');
    await removeLogin(first.id);
    expect(listLogins()).toEqual([]);
    expect(kept.size).toBe(0);
  });

  it('says so when the Keychain did not keep it', async () => {
    vi.mocked(keychain.run).mockResolvedValue('');
    await expect(addLogin('example.com', 'mia', 'p')).rejects.toThrow('did not keep it');
    expect(listLogins()).toEqual([]);
  });
});
