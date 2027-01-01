import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { stateFolder } from '@/lib/plugins/files';

/**
 * The network addresses the person allowed for one app view: per server (its key) and per card (its address). Kept in the state
 * folder, so the next start does not ask again; a new address asks again. Server only.
 */
const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);
const fileOf = (key: string, uri: string): string => path.join(stateFolder(), 'mcp-apps', 'network', `${digest(`${key}|${uri}`)}.json`);

export async function allowedHostsOf(key: string, uri: string): Promise<string[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(fileOf(key, uri), 'utf8')) as { hosts?: unknown };
    return Array.isArray(parsed.hosts) ? parsed.hosts.filter((host): host is string => typeof host === 'string') : [];
  } catch {
    return [];
  }
}

/** Adds hosts the person allowed. The caller has checked them against the view's declared list. */
export async function allowHostsFor(key: string, uri: string, hosts: readonly string[]): Promise<string[]> {
  const next = [...new Set([...(await allowedHostsOf(key, uri)), ...hosts])];
  const file = fileOf(key, uri);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ version: 1, hosts: next }), { mode: 0o600 });
  await fs.rename(temp, file);
  return next;
}
