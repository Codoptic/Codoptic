/**
 * Saved agents, one Markdown file each in the Tic's folder. Saving over an agent first keeps its earlier version in a
 * history folder, so "make it weekly" can be undone. A file that does not read back is left out of the list, never repaired.
 */
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { ticFolder } from '../store';
import { type AgentFile, parseAgentFile, renderAgentFile } from './agentFile';

const MAX_FILE_BYTES = 64 * 1024;

export function agentSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return slug || 'agent';
}

const agentsFolder = (ticId: string) => path.join(ticFolder(ticId), 'agents');
const historyFolder = (ticId: string) => path.join(agentsFolder(ticId), 'history');

/** Writes the agent. An earlier file of the same name is copied to history first, so no version is lost. */
export async function saveAgent(ticId: string, agent: AgentFile): Promise<{ file: string; keptVersion?: string }> {
  const folder = agentsFolder(ticId);
  await mkdir(historyFolder(ticId), { recursive: true });
  const file = path.join(folder, `${agentSlug(agent.name)}.md`);
  let keptVersion: string | undefined;
  const previous = await readFile(file, 'utf8').catch(() => null);
  if (previous !== null) {
    const parsed = parseAgentFile(previous);
    const version = parsed.ok ? parsed.agent.version : 0;
    keptVersion = path.join(historyFolder(ticId), `${agentSlug(agent.name)}.v${version}.md`);
    await writeFileAtomic(keptVersion, previous);
  }
  await writeFileAtomic(file, renderAgentFile(agent));
  return { file, ...(keptVersion ? { keptVersion } : {}) };
}

/** Every saved agent that reads back. An unreadable or oversized file is skipped. */
export async function listAgents(ticId: string): Promise<AgentFile[]> {
  const folder = agentsFolder(ticId);
  const names = await readdir(folder).catch(() => [] as string[]);
  const agents: AgentFile[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.md')).sort()) {
    const file = path.join(folder, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || info.size > MAX_FILE_BYTES) continue;
    const parsed = parseAgentFile(await readFile(file, 'utf8').catch(() => ''));
    if (parsed.ok) agents.push(parsed.agent);
  }
  return agents;
}

/** Earlier versions of one agent, newest first, as the file names that hold them. */
export async function agentHistory(ticId: string, name: string): Promise<string[]> {
  const prefix = `${agentSlug(name)}.v`;
  const names = await readdir(historyFolder(ticId)).catch(() => [] as string[]);
  return names.filter((entry) => entry.startsWith(prefix) && entry.endsWith('.md')).sort((a, b) => (Number(/\.v(\d+)\.md$/.exec(b)?.[1]) - Number(/\.v(\d+)\.md$/.exec(a)?.[1])));
}

/** One earlier version, read back from its file. Null when it is missing or does not read back. */
export async function readVersion(ticId: string, name: string, version: number): Promise<AgentFile | null> {
  const text = await readFile(path.join(historyFolder(ticId), `${agentSlug(name)}.v${version}.md`), 'utf8').catch(() => null);
  if (text === null) return null;
  const parsed = parseAgentFile(text);
  return parsed.ok ? parsed.agent : null;
}

/** Keeps one earlier version of an agent in history, so "change" can be undone and earlier versions can be listed. */
export async function keepVersion(ticId: string, agent: AgentFile): Promise<string> {
  await mkdir(historyFolder(ticId), { recursive: true });
  const file = path.join(historyFolder(ticId), `${agentSlug(agent.name)}.v${agent.version}.md`);
  await writeFileAtomic(file, renderAgentFile(agent));
  return file;
}
