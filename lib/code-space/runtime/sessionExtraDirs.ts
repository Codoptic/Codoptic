import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function dir(): string {
  return path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic', 'projects'), '_session-dirs');
}

function fileOf(sessionId: string): string {
  return path.join(dir(), `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.json`);
}

export async function loadExtraDirs(sessionId: string, root: string): Promise<string[]> {
  try {
    const saved = JSON.parse(await fs.readFile(fileOf(sessionId), 'utf8')) as { root?: string; extraDirs?: string[] };
    if (saved.root && path.resolve(saved.root) !== path.resolve(root)) return [];
    return Array.isArray(saved.extraDirs) ? saved.extraDirs.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveExtraDirs(sessionId: string, root: string, extraDirs: readonly string[]): Promise<void> {
  await fs.mkdir(dir(), { recursive: true });
  const target = fileOf(sessionId);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ root, extraDirs }), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temp, target);
}
