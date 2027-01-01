// @vitest-environment node
/**
 * The setup script's requests, against a fake Cloudflare. A preload replaces fetch inside the child process, so no request leaves
 * this Mac. Checks: the Worker gets the visitor proof as a secret binding, the MAC binding stays, the proof is kept only in the
 * site's record (0600) and is the same on a second run, and the gateway reads it from that record.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { visitorProofSecret } from '@/lib/share/visitor';

const run = promisify(execFile);
const SCRIPT = path.resolve(__dirname, 'setup-cloudflare.mjs');
const PRELOAD = `
import fs from 'node:fs';
const log = process.env.FAKE_CF_LOG;
const json = (value) => new Response(JSON.stringify({ success: true, result: value }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  const where = u.pathname.replace(/^.*\\/accounts\\/[^/]+/, '');
  let meta = null;
  if (opts.body instanceof FormData) meta = JSON.parse(await opts.body.get('metadata').text());
  fs.appendFileSync(log, JSON.stringify({ method: opts.method || 'GET', where, auth: opts.headers?.authorization ?? null, meta }) + '\\n');
  if (where === '/workers/subdomain') return json({ subdomain: 'example-sub' });
  if (where === '/cfd_tunnel') return json([{ id: 'tun1' }]);
  if (where === '/cfd_tunnel/tun1/token') return json('tunnel-token-fake');
  if (where === '/connectivity/directory/services') return json(opts.method === 'POST' ? { service_id: 'svc1' } : []);
  if (where === '/workers/scripts/codoptic') return json({});
  if (where === '/workers/scripts/codoptic/subdomain') return json({});
  return new Response('{}', { status: 404 });
};
`;

let dir: string;
let preload: string;
let log: string;

function env(stateDir: string): NodeJS.ProcessEnv {
  return { ...process.env, CODOPTIC_CLOUDFLARE_API_TOKEN: 'fake-token', CODOPTIC_CLOUDFLARE_ACCOUNT_ID: 'fake-account', CODOPTIC_STATE_DIR: stateDir, FAKE_CF_LOG: log };
}

function requests(): Array<{ method: string; where: string; auth: string | null; meta: { bindings?: Array<Record<string, unknown>> } | null }> {
  return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-cf-'));
  preload = path.join(dir, 'fake-cloudflare.mjs');
  log = path.join(dir, 'requests.log');
  writeFileSync(preload, PRELOAD);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the setup script gives the Worker the visitor proof, as a secret, and keeps it on the Mac only', () => {
  const state = () => path.join(dir, 'state');

  it('the first run makes the proof, binds it as a secret, and keeps MAC and PORT', async () => {
    await run(process.execPath, ['--import', pathToFileURL(preload).href, SCRIPT], { env: env(state()) });
    const put = requests().find((r) => r.method === 'PUT' && r.where === '/workers/scripts/codoptic');
    expect(put).toBeTruthy();
    const bindings = put!.meta!.bindings!;
    const secret = bindings.find((b) => b.name === 'VISITOR_PROOF');
    expect(secret).toMatchObject({ type: 'secret_text' });
    expect(bindings.find((b) => b.name === 'MAC')).toMatchObject({ type: 'vpc_service' });
    expect(bindings.find((b) => b.name === 'PORT')).toMatchObject({ type: 'plain_text', text: '3290' });
    const record = JSON.parse(readFileSync(path.join(state(), 'remote', 'secrets.json'), 'utf8'));
    expect(record.visitorProof).toBe(secret!.text);
    expect(String(record.visitorProof).length).toBeGreaterThanOrEqual(32);
    expect(statSync(path.join(state(), 'remote', 'secrets.json')).mode & 0o777).toBe(0o600);
  }, 60_000);

  it('a second run keeps the same proof, and the gateway reads it from the record', async () => {
    const before = JSON.parse(readFileSync(path.join(state(), 'remote', 'secrets.json'), 'utf8')).visitorProof;
    await run(process.execPath, ['--import', pathToFileURL(preload).href, SCRIPT], { env: env(state()) });
    const after = JSON.parse(readFileSync(path.join(state(), 'remote', 'secrets.json'), 'utf8')).visitorProof;
    expect(after).toBe(before);
    process.env.CODOPTIC_STATE_DIR = state();
    try {
      expect(visitorProofSecret()).toBe(before);
    } finally {
      delete process.env.CODOPTIC_STATE_DIR;
    }
  }, 60_000);

  it('no request carries the proof in a header or a URL, and no environment variable holds it', async () => {
    const proof = JSON.parse(readFileSync(path.join(state(), 'remote', 'secrets.json'), 'utf8')).visitorProof;
    for (const r of requests()) expect(JSON.stringify({ where: r.where, auth: r.auth })).not.toContain(proof);
    expect(existsSync(path.join(state(), 'remote', 'secrets.json'))).toBe(true);
    expect(process.env.CODOPTIC_VISITOR_SECRET).toBeUndefined();
  });
});
