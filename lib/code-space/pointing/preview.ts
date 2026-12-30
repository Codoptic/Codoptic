/**
 * The address the project's own server printed when a check started it (screenCheck/devServer.ts). Kept for the process, so
 * "Open the preview" can open it. Only a local address is kept: the browser is never sent anywhere else from here.
 */
import { processShared } from '@/lib/processShared';

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;
const known = processShared('pointing.preview', () => ({ last: null as { origin: string; at: number } | null }));

export function rememberPreview(origin: string): void {
  if (LOCAL.test(origin)) known.last = { origin, at: Date.now() };
}

export function knownPreview(): { origin: string; at: number } | null {
  return known.last;
}

export function forgetPreview(): void {
  known.last = null;
}
