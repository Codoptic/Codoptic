import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Per-launch API token.
 *
 * The Code Space API can run commands, write files and approve agent tool calls, so a
 * Host/Origin check alone is not enough: any process that can reach the port could call it.
 * Every launch mints a random token. The browser receives it as an HttpOnly cookie when it
 * loads a page; scripts and the eval harness read it from the token file (mode 0600) or send
 * it as `Authorization: Bearer`. `CODOPTIC_API_TOKEN` pins it for managed setups.
 *
 * The token lives on `globalThis` so the proxy and every route bundle in this process agree.
 * This raises the bar for other local users, LAN hosts and stray scripts. It is not a sandbox:
 * the agent runs as the same OS user, so the agent's own shell can still read the token file
 * (the command policy and secret-file filters flag that, but only a real sandbox prevents it).
 */
export const API_TOKEN_COOKIE = 'codoptic_session';
export const API_TOKEN_HEADER = 'x-codoptic-token';

const SLOT = Symbol.for('codoptic.apiToken');
type Holder = { [SLOT]?: string };

export function tokenFilePath(): string {
  return process.env.CODOPTIC_API_TOKEN_FILE || path.join(process.cwd(), '.codoptic-cache', 'api-token');
}

export function getApiToken(): string {
  const pinned = process.env.CODOPTIC_API_TOKEN?.trim();
  if (pinned) return pinned;
  const holder = globalThis as Holder;
  if (holder[SLOT]) return holder[SLOT];
  const token = randomBytes(32).toString('base64url');
  holder[SLOT] = token;
  try {
    const file = tokenFilePath();
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
  } catch {
    // Read-only checkouts still work: the cookie path does not need the file.
  }
  return token;
}

/** Constant-time string comparison that works in any runtime (no node:crypto dependency). */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface TokenInput {
  cookie?: string | null;
  authorization?: string | null;
  tokenHeader?: string | null;
}

export function extractToken(input: TokenInput): string {
  const bearer = /^Bearer\s+(.+)$/i.exec(input.authorization?.trim() ?? '');
  if (bearer?.[1]) return bearer[1].trim();
  if (input.tokenHeader?.trim()) return input.tokenHeader.trim();
  for (const part of (input.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === API_TOKEN_COOKIE) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return '';
}

export function isAuthorised(input: TokenInput, expected = getApiToken()): boolean {
  const presented = extractToken(input);
  return presented.length > 0 && safeEqual(presented, expected);
}
