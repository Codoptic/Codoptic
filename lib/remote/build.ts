import { readFileSync } from 'node:fs';
import path from 'node:path';

let known: string | null = null;

/** Which build of the app is serving, so a phone left open can tell it is showing an older one. Empty in development. */
export function buildId(): string {
  if (known === null) {
    try { known = readFileSync(path.join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim(); } catch { known = ''; }
  }
  return known;
}
