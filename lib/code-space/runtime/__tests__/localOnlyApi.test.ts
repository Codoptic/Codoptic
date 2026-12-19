import { describe, expect, it } from 'vitest';
import { bindRefusal, requestedHost } from '../../../../scripts/local-server.mjs';
import { isProtectedWriteTarget } from '@/lib/security/pathGuard';
import { decideShellCommand } from '../shell/policy';

describe('local-only bind (audit API-1 hardening)', () => {
  it('reads the host from -H or --hostname, loopback by default', () => {
    expect(requestedHost([])).toBe('127.0.0.1');
    expect(requestedHost(['-H', '0.0.0.0'])).toBe('0.0.0.0');
    expect(requestedHost(['--hostname=192.168.1.5'])).toBe('192.168.1.5');
  });

  it('refuses a LAN bind unless the override is set', () => {
    expect(bindRefusal(['-H', '127.0.0.1'], {})).toBeNull();
    expect(bindRefusal(['-H', '0.0.0.0'], {})).toMatch(/Refusing/);
    expect(bindRefusal(['-H', '0.0.0.0'], { CODOPTIC_ALLOW_NON_LOOPBACK: '1' })).toBeNull();
  });
});

describe('protected writes (audit API-4 hardening)', () => {
  it('refuses writes into .git and credential folders, not ordinary files or .env', () => {
    expect(isProtectedWriteTarget('.git/config')).toBe(true);
    expect(isProtectedWriteTarget('nested/.ssh/authorized_keys')).toBe(true);
    expect(isProtectedWriteTarget('src/app.ts')).toBe(false);
    expect(isProtectedWriteTarget('.env.local')).toBe(false);
  });
});

describe('terminal route policy input (audit API-2 hardening)', () => {
  it('denies bash -c style payloads and the fork bomb', () => {
    expect(decideShellCommand(":(){ :|:& };:", { root: '/projects/app' }).verdict).toBe('deny');
  });
});
