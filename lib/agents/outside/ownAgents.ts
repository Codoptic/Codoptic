import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import type { AcpProgram } from './acpPrograms';
import { agentName, asOutsideAgent, type OwnAgentId } from './types';

/** Agents the person added by the command that starts them as an Agent Client Protocol server. Added on the Mac only: a command here is run. */
const OwnAgent = z.object({ id: z.custom<OwnAgentId>((id) => typeof id === 'string' && id.startsWith('own:') && Boolean(asOutsideAgent(id))), command: z.string().min(1).max(1_000) });
export type OwnAgent = z.infer<typeof OwnAgent>;

const file = () => path.join(projectStateBase(), '_outside', 'own-agents.json');

export function ownAgents(): OwnAgent[] {
  try {
    const value: unknown = JSON.parse(readFileSync(file(), 'utf8'));
    return Array.isArray(value) ? value.flatMap((item) => OwnAgent.safeParse(item).data ?? []) : [];
  } catch {
    return [];
  }
}

// One change at a time: two at once each wrote the list they had read, and one agent was lost.
let line: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = line.then(work);
  line = mine.catch(() => undefined);
  return mine;
}

async function save(agents: OwnAgent[]): Promise<void> {
  mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file(), JSON.stringify(agents, null, 2), 0o600);
}

/** The words of a command as a shell would split them, with quotes. No variables, pipes or other shell features: none is run. */
export function commandWords(command: string): string[] {
  return [...command.trim().matchAll(/(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|((?:[^\s"'\\]|\\.)+))(\s*)/g)].reduce<{ words: string[]; open: boolean }>(({ words, open }, [, double, single, bare, gap]) => {
    const text = double?.replace(/\\(["\\])/g, '$1') ?? single ?? bare?.replace(/\\(.)/g, '$1') ?? '';
    if (open) words[words.length - 1] += text;
    else words.push(text);
    return { words, open: !gap };
  }, { words: [], open: false }).words;
}

export async function addOwnAgent(name: string, command: string): Promise<{ ok: true; agent: OwnAgent } | { ok: false; message: string }> {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  if (!slug) return { ok: false, message: 'Give it a name with letters or numbers.' };
  if (!commandWords(command).length) return { ok: false, message: 'Enter the command that starts it.' };
  const id: OwnAgentId = `own:${slug}`;
  return inTurn(async () => {
    const all = ownAgents();
    if (all.some((item) => item.id === id)) return { ok: false, message: `There is already an agent called ${agentName(id)}.` };
    const agent = { id, command: command.trim() };
    await save([...all, agent]);
    return { ok: true, agent };
  });
}

export async function removeOwnAgent(id: string): Promise<boolean> {
  return inTurn(async () => {
    const all = ownAgents();
    const rest = all.filter((item) => item.id !== id);
    if (rest.length === all.length) return false;
    await save(rest);
    return true;
  });
}

export function ownProgram(id: OwnAgentId): AcpProgram {
  const [program = '', ...args] = commandWords(ownAgents().find((item) => item.id === id)?.command ?? '');
  return { id, name: agentName(id), programs: program ? [program] : [], args, signIn: program };
}
