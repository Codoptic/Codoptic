import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isLocalServerUrl } from '@/lib/code-space/cli/exec';

/**
 * The MCP run tools' link to a running Codoptic server: its normal local API, with the per-launch token from the file the
 * server writes (the same file scripts/agent-eval/lib/token.ts reads). Only an address on this machine is used, and the
 * token is never put in an error or a tool result.
 */

export const DEFAULT_CODOPTIC_URL = 'http://127.0.0.1:3000';
const REQUEST_MS = 20_000;

export class CodopticError extends Error {}

export interface CodopticResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface CodopticClient {
  request(method: 'GET' | 'POST', route: string, body?: unknown): Promise<CodopticResponse>;
}

export interface CodopticClientOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  fetch?: typeof fetch;
}

/** The token a request sends: CODOPTIC_API_TOKEN, else the token file (CODOPTIC_API_TOKEN_FILE, else this folder's cache). */
export function readApiToken(env: Record<string, string | undefined>, cwd: string): string {
  const pinned = env.CODOPTIC_API_TOKEN?.trim();
  if (pinned) return pinned;
  const file = env.CODOPTIC_API_TOKEN_FILE || path.join(cwd, '.codoptic-cache', 'api-token');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export function createCodopticClient(options: CodopticClientOptions = {}): CodopticClient {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const doFetch = options.fetch ?? fetch;

  return {
    async request(method, route, body) {
      const base = (env.CODOPTIC_URL?.trim() || DEFAULT_CODOPTIC_URL).replace(/\/+$/, '');
      if (!isLocalServerUrl(base)) {
        throw new CodopticError('CODOPTIC_URL is not an address on this machine. The Codoptic run tools only talk to localhost.');
      }
      const token = readApiToken(env, cwd);
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';

      let response: Response;
      try {
        response = await doFetch(`${base}${route}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(REQUEST_MS),
        });
      } catch (error) {
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        if (timedOut) throw new CodopticError(`Codoptic did not answer within ${REQUEST_MS / 1000} seconds at ${base}.`);
        throw new CodopticError(`Codoptic is not running at ${base}. Start it in the Codoptic folder with npm run dev (or npm start), or set CODOPTIC_URL to its address.`);
      }
      if (response.status === 401) {
        throw new CodopticError('Codoptic refused the API token. Start Codoptic again so it writes .codoptic-cache/api-token, or set CODOPTIC_API_TOKEN_FILE to that file.');
      }
      const parsed = (await response.json().catch(() => ({}))) as unknown;
      const object = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      return { status: response.status, body: object };
    },
  };
}

/** The message a server error carries, or a plain one when it has none. Never the raw body. */
export function serverMessage(response: CodopticResponse): string {
  const error = response.body.error;
  if (typeof error === 'string' && error.trim()) return error.slice(0, 500);
  return `Codoptic answered ${response.status}.`;
}
