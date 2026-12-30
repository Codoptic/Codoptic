/**
 * The address of each project's running app, as the project's own server printed it (screenCheck/devServer.ts). Kept per project
 * folder for the process, so "Open the preview" in one project never opens another project's app. Only a local address is kept,
 * and one is offered only while something still answers on it: the browser is never sent anywhere else from here.
 */
import { createConnection } from 'node:net';
import path from 'node:path';
import { processShared } from '@/lib/processShared';

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;
/** A loopback connection that takes longer than this is judged as not answering. */
const ANSWER_MS = 1000;
type Known = { origin: string; at: number };
const known = processShared('pointing.previewsByRoot', () => ({ byRoot: new Map<string, Known>() }));

const keyOf = (root: string) => path.resolve(root);

export function rememberPreview(root: string, origin: string): void {
  if (root && LOCAL.test(origin)) known.byRoot.set(keyOf(root), { origin, at: Date.now() });
}

/** The address last remembered for this project folder, whether or not it still answers. */
export function knownPreview(root: string): Known | null {
  return known.byRoot.get(keyOf(root)) ?? null;
}

/** Forgets one project's address, or every project's when no folder is given. */
export function forgetPreview(root?: string): void {
  if (root === undefined) known.byRoot.clear();
  else known.byRoot.delete(keyOf(root));
}

/** True when a connection to the local address is accepted within ANSWER_MS. Never throws. */
export function answersLocally(origin: string, ms = ANSWER_MS): Promise<boolean> {
  const url = new URL(origin);
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  return new Promise((resolve) => {
    const socket = createConnection({ host: url.hostname.replace(/^\[|\]$/g, ''), port, timeout: ms });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/**
 * The project's address when it is known and still answers. `null` when none is known; `'down'` when one is known but nothing
 * answers on it any more, so it is not offered.
 */
export async function livePreview(root: string): Promise<Known | 'down' | null> {
  const found = knownPreview(root);
  if (!found) return null;
  return (await answersLocally(found.origin)) ? found : 'down';
}
