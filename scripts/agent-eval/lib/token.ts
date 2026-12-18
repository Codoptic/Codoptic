import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The per-launch API token: env first, then the file the server wrote (mode 0600). */
export function loadApiToken(): string {
  const pinned = process.env.CODOPTIC_API_TOKEN?.trim();
  if (pinned) return pinned;
  const file = process.env.CODOPTIC_API_TOKEN_FILE || path.join(process.cwd(), '.codoptic-cache', 'api-token');
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = loadApiToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}
