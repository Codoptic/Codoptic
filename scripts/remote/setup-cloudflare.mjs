#!/usr/bin/env node
// Creates (once) what the fixed phone address needs in your Cloudflare account: a workers.dev name, a tunnel, a private
// service that points at the gateway's loopback port, and the forwarding Worker. Safe to run again: it reuses what exists.
// Reads CODOPTIC_CLOUDFLARE_API_TOKEN and CODOPTIC_CLOUDFLARE_ACCOUNT_ID; keeps its record in ~/.codoptic/remote.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const token = process.env.CODOPTIC_CLOUDFLARE_API_TOKEN;
const account = process.env.CODOPTIC_CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) throw new Error('Set CODOPTIC_CLOUDFLARE_API_TOKEN and CODOPTIC_CLOUDFLARE_ACCOUNT_ID first.');
const dir = path.join(process.env.CODOPTIC_STATE_DIR ?? path.join(os.homedir(), '.codoptic'), 'remote');
const file = path.join(dir, 'secrets.json');
const NAME = process.env.CODOPTIC_REMOTE_NAME ?? 'codoptic';
const port = Number(process.env.CODOPTIC_REMOTE_PORT ?? 3290);

let saved = {};
try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
const save = () => { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(file, JSON.stringify(saved, null, 1), { mode: 0o600 }); };
// The proof that the Worker's visitor address is genuine. Made once, kept only in this record (0600) and given to the Worker as a
// secret binding. The owner never types it, and no environment variable holds it.
if (!saved.visitorProof) saved.visitorProof = randomBytes(32).toString('base64url');
save();

async function api(method, where, body, form) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${where}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: form ?? (body ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${method} ${where.split('/').slice(0, 3).join('/')}: ${res.status} ${(data.errors ?? []).map((e) => e.message).join('; ')}`), { status: res.status });
  return data.result;
}

const found = await api('GET', '/workers/subdomain').catch((error) => { if (error.status === 404) return null; throw error; });
saved.subdomain = found?.subdomain ?? (await api('PUT', '/workers/subdomain', { subdomain: `codoptic-${randomBytes(4).toString('hex')}` })).subdomain;
save();
console.log('workers.dev name ready');

const tunnels = await api('GET', `/cfd_tunnel?is_deleted=false&name=${encodeURIComponent(NAME)}`);
saved.tunnelId = tunnels[0]?.id ?? (await api('POST', '/cfd_tunnel', { name: NAME, config_src: 'cloudflare' })).id;
saved.tunnelToken = await api('GET', `/cfd_tunnel/${saved.tunnelId}/token`);
save();
console.log('tunnel ready');

const service = { name: NAME, type: 'http', http_port: port, host: { ipv4: '127.0.0.1', network: { tunnel_id: saved.tunnelId } } };
const services = await api('GET', '/connectivity/directory/services');
const existing = services.find((item) => item.name === NAME);
saved.serviceId = (existing ? await api('PUT', `/connectivity/directory/services/${existing.service_id}`, service) : await api('POST', '/connectivity/directory/services', service)).service_id;
save();
console.log('private service ready');

const form = new FormData();
form.set('metadata', new Blob([JSON.stringify({
  main_module: 'worker.js',
  compatibility_date: '2026-12-01',
  bindings: [
    { type: 'vpc_service', name: 'MAC', service_id: saved.serviceId },
    { type: 'plain_text', name: 'PORT', text: String(port) },
    { type: 'secret_text', name: 'VISITOR_PROOF', text: saved.visitorProof },
  ],
  observability: { enabled: false },
})], { type: 'application/json' }));
const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'worker.js'), 'utf8');
form.set('worker.js', new Blob([source], { type: 'application/javascript+module' }), 'worker.js');
await api('PUT', `/workers/scripts/${NAME}`, undefined, form);
await api('POST', `/workers/scripts/${NAME}/subdomain`, { enabled: true, previews_enabled: false });
saved.port = port;
saved.url = `https://${NAME}.${saved.subdomain}.workers.dev`;
save();
console.log(`address ready: ${saved.url}`);
