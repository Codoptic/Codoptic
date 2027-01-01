import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { McpSession } from '@/lib/code-space/runtime/mcp/session';
import { networkHostOf, declaredHosts } from '../network';
import { cardCsp } from '../csp';
import { CARD_MIME, MAX_NETWORK_HOSTS } from '../constants';

describe('which network addresses a card may ask for (network.ts)', () => {
  it('accepts an https address of a public name, with or without its slash', () => {
    expect(networkHostOf('https://api.example.com')).toBe('api.example.com');
    expect(networkHostOf('https://api.example.com/')).toBe('api.example.com');
  });

  it('refuses http, wildcards, addresses of machines, local names, ports, paths, user names and bare public suffixes', () => {
    for (const bad of ['http://api.example.com', 'https://*.example.com', 'https://10.0.0.1', 'https://[::1]', 'https://printer.local', 'https://localhost', 'https://service.internal', 'https://api.example.com:8443', 'https://api.example.com/path', 'https://user@api.example.com', 'https://api.example.com?x=1', 'https://github.io', 'https://co.uk', 'ws://api.example.com', 'api.example.com', 42]) {
      expect(networkHostOf(bad)).toBeNull();
    }
  });

  it('a declared list keeps only the addresses that pass, once each, and at most the limit', () => {
    const csp = {
      connectDomains: ['https://api.example.com', 'http://plain.example.com', 'https://api.example.com'],
      resourceDomains: ['https://*.example.com', 'https://cdn.example.net'],
    };
    expect(declaredHosts(csp)).toEqual(['api.example.com', 'cdn.example.net']);
    const many = { connectDomains: Array.from({ length: 20 }, (_, i) => `https://h${i}.example.com`) };
    expect(declaredHosts(many)).toHaveLength(MAX_NETWORK_HOSTS);
    expect(declaredHosts(undefined)).toEqual([]);
  });

  it('a card with no allowed address has no network in its policy at all', () => {
    expect(cardCsp([])).toContain("connect-src 'none'");
    expect(cardCsp(['api.example.com'])).toContain('connect-src https://api.example.com');
  });
});

describe('the person\'s allowed addresses are kept per app and per card, and a new address asks again (networkStore.ts, server.ts)', () => {
  let stateDir = '';
  let server: typeof import('../server');
  let store: typeof import('../networkStore');

  beforeEach(async () => {
    stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-apps-net-'));
    process.env.CODOPTIC_STATE_DIR = stateDir;
    server = await import('../server');
    store = await import('../networkStore');
    server.resetCardRegistryForTests();
  });

  afterEach(async () => {
    await fs.rm(stateDir, { recursive: true, force: true });
  });

  /** A running app whose view declares the given addresses in its resource (_meta.ui.csp). */
  function appWith(declared: unknown) {
    return {
      state: 'ready',
      readCardResource: async () => ({ html: '<p>view</p>', mimeType: CARD_MIME, csp: declared }),
    } as unknown as McpSession;
  }

  it('a view opens with no address until the person allows it, and asks only for what it declares', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'maps', fingerprint: 'n1' });
    server.registerCardServer(key, 'maps', appWith({ connectDomains: ['https://api.example.com'] }));
    const view = await server.readView({ key, uri: 'ui://maps/view' });
    expect(view).toMatchObject({ ok: true, network: { declared: ['api.example.com'], allowed: [] } });
  });

  it('an allowed address is kept for that app and card; an address it did not declare is not kept', async () => {
    const key = server.cardServerKey({ root: '/p', scope: 'user', name: 'maps', fingerprint: 'n2' });
    server.registerCardServer(key, 'maps', appWith({ connectDomains: ['https://api.example.com'] }));
    const allowed = await server.allowCardNetwork({ key, uri: 'ui://maps/view' }, ['api.example.com', 'evil.example.net']);
    expect(allowed).toEqual({ ok: true, allowed: ['api.example.com'] });
    expect(await server.readView({ key, uri: 'ui://maps/view' })).toMatchObject({ network: { allowed: ['api.example.com'] } });
    // Another card of the same app asks again.
    expect(await server.readView({ key, uri: 'ui://maps/other' })).toMatchObject({ ok: true, network: { declared: ['api.example.com'], allowed: [] } });
  });

  it('a new address that the view declares later asks again, the old one stays allowed', async () => {
    await store.allowHostsFor('k', 'ui://x', ['api.example.com']);
    expect(await store.allowedHostsOf('k', 'ui://x')).toEqual(['api.example.com']);
    await store.allowHostsFor('k', 'ui://x', ['cdn.example.net']);
    expect(await store.allowedHostsOf('k', 'ui://x')).toEqual(['api.example.com', 'cdn.example.net']);
  });
});
