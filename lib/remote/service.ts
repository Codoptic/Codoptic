import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import type http from 'node:http';
import { ownPort, PHONE_GATEWAY_PORT, TUNNEL_STATUS_PORT } from '@/lib/security/ownServer';
import { processShared } from '@/lib/processShared';
import { closePairing, endSessionsOf, openPairing, pairingUntil, type Site } from './access';
import { createGateway } from './gateway';
import { forgetDiagrams, readRemote, readRemoteSecrets, updateRemote } from './store';

/**
 * Phone access as a whole: the gateway, Cloudflare's tunnel to it, and keeping the Mac awake while it is on. Off means all
 * three are gone, so the address leads nowhere.
 */

const RETRY_MS = [2_000, 5_000, 15_000, 60_000];

interface ServiceState {
  server: http.Server | null;
  tunnel: ChildProcess | null;
  awake: ChildProcess | null;
  retry: ReturnType<typeof setTimeout> | null;
  tries: number;
  site: Site | null;
  problem: string | null;
}
const state = processShared<ServiceState>('remote.service', () => ({ server: null, tunnel: null, awake: null, retry: null, tries: 0, site: null, problem: null }));

export const gatewayPort = (): number | null => (state.server ? ((state.server.address() as { port: number } | null)?.port ?? null) : null);

const cloudflared = () => ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared'].find((file) => existsSync(file)) ?? null;

/** Ends with this process, also when it is killed: a tunnel left behind would keep the address half alive. */
function childOf(command: string, args: string[], env: Record<string, string>): ChildProcess {
  const script = `"$0" "$@" & c=$!; trap 'kill $c 2>/dev/null; exit' TERM INT HUP; while kill -0 ${process.pid} 2>/dev/null && kill -0 $c 2>/dev/null; do sleep 2; done; kill $c 2>/dev/null; wait $c`;
  return spawn('/bin/sh', ['-c', script, command, ...args], { stdio: 'ignore', env: env as NodeJS.ProcessEnv });
}

export async function startRemote(): Promise<void> {
  if (state.server) return;
  const [remote, secrets] = await Promise.all([readRemote(), readRemoteSecrets()]);
  if (!remote.enabled) return;
  if (!secrets.url || !secrets.tunnelToken) return void (state.problem = 'The address is not set up yet. Run scripts/remote/setup-cloudflare.mjs once.');
  const { origin, host } = new URL(secrets.url);
  state.site = { origin, host };
  const server = createGateway({ site: () => state.site, app: () => (ownPort() ? `http://127.0.0.1:${ownPort()}` : null) });
  const listening = await new Promise<boolean>((resolve) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      state.problem = error.code === 'EADDRINUSE' ? 'Another copy of Codoptic on this Mac is already serving phones.' : `The phone gateway did not start: ${error.message}`;
      resolve(false);
    });
    server.listen(secrets.port ?? PHONE_GATEWAY_PORT, '127.0.0.1', () => resolve(true));
  });
  if (!listening) {
    // The copy being replaced may still be closing. Giving up here left the owner's phone on a dead server (26 Dec 2026).
    state.retry = setTimeout(() => void startRemote().catch(() => undefined), RETRY_MS[Math.min(state.tries++, RETRY_MS.length - 1)]);
    state.retry.unref?.();
    return;
  }
  leaveOnSignal();
  server.on('error', (error) => console.error('[phone]', error.message));
  state.server = server;
  state.problem = null;
  state.tries = 0;
  openTunnel(secrets.tunnelToken);
  if (process.platform === 'darwin') state.awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => undefined);
}

/**
 * Next.js waits for open requests before it exits, and a phone's live stream never ends by itself: the old server stayed for
 * hours, holding the gateway's port. So the phones are let go first, and nothing may hold the exit for long.
 */
const leaveOnSignal = processShared('remote.leave', () => {
  let set = false;
  return () => {
    if (set) return;
    set = true;
    for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]] as const) {
      process.once(signal, () => {
        void stopRemote();
        setTimeout(() => process.exit(code), 8_000).unref();
      });
    }
  };
});

function openTunnel(token: string): void {
  const command = cloudflared();
  if (!command) return void (state.problem = 'cloudflared is not installed. Install it with: brew install cloudflared');
  const child = childOf(command, ['tunnel', '--no-autoupdate', '--metrics', `127.0.0.1:${TUNNEL_STATUS_PORT}`, 'run'], { PATH: '/usr/bin:/bin', HOME: process.env.HOME ?? '/', TUNNEL_TOKEN: token });
  state.tunnel = child;
  const started = Date.now();
  const again = () => {
    if (state.tunnel !== child || !state.server) return;
    state.tunnel = null;
    if (Date.now() - started > 5 * 60_000) state.tries = 0;
    state.retry = setTimeout(() => openTunnel(token), RETRY_MS[Math.min(state.tries++, RETRY_MS.length - 1)]);
    state.retry.unref?.();
  };
  child.on('error', again);
  child.on('exit', again);
}

export async function stopRemote(): Promise<void> {
  const { server, tunnel, awake, retry } = state;
  Object.assign(state, { server: null, tunnel: null, awake: null, retry: null });
  if (retry) clearTimeout(retry);
  tunnel?.kill('SIGTERM');
  awake?.kill();
  closePairing();
  endSessionsOf();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export async function setRemote(on: boolean): Promise<void> {
  await updateRemote((remote) => { remote.enabled = on; });
  if (on) await startRemote();
  else {
    await stopRemote();
    await forgetDiagrams();
    state.problem = null;
  }
}

async function tunnelReady(): Promise<boolean> {
  if (!state.tunnel) return false;
  return fetch(`http://127.0.0.1:${TUNNEL_STATUS_PORT}/ready`, { signal: AbortSignal.timeout(1_500) }).then((answer) => answer.ok, () => false);
}

export async function remoteStatus() {
  const [remote, secrets, connected] = await Promise.all([readRemote(), readRemoteSecrets(), tunnelReady()]);
  return {
    configured: Boolean(secrets.url && secrets.tunnelToken),
    enabled: remote.enabled,
    running: state.server !== null,
    connected,
    address: secrets.url ?? null,
    problem: state.problem,
    pairingUntil: pairingUntil(),
    phones: remote.phones.map(({ id, name, createdAt, lastSeenAt, push }) => ({ id, name, createdAt, lastSeenAt, notifications: Boolean(push) })),
  };
}
export type RemoteStatus = Awaited<ReturnType<typeof remoteStatus>>;

/** A link that pairs one phone. The code is after the #, which a browser never sends to any server. */
export function pairingLink(): { link: string; expiresAt: number } | null {
  if (!state.server || !state.site) return null;
  const { code, expiresAt } = openPairing();
  return { link: `${state.site.origin}/pair#${code}`, expiresAt };
}
