import { promises as fs } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { withFileLock } from '@/lib/code-space/runtime/fileLock';
import type { AgentId, OutsideAgentId } from './types';

/**
 * Which conversation of an outside agent belongs to which Codoptic session, so the next message goes on with it. Only its name is
 * kept: the conversation itself stays with that program.
 */
export interface OutsideConversation {
  id: string;
  /** The folder it works in. A conversation is not taken along to another folder. */
  cwd: string;
  /** Messages of the Codoptic session it has seen. */
  said: number;
  /** The message after those did not reach it for sure: it was signed out, or its turn failed at once. It is told again. */
  unheard?: true;
  at: number;
}
interface SessionAgents { last?: AgentId; agents: Partial<Record<OutsideAgentId, OutsideConversation>>; at: number }

const KEPT = 2_000;
const file = () => path.join(projectStateBase(), '_outside', 'conversations.json');

async function all(): Promise<Record<string, SessionAgents>> {
  try {
    const value = JSON.parse(await fs.readFile(file(), 'utf8')) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, SessionAgents>) : {};
  } catch {
    return {};
  }
}

export async function sessionAgents(sessionId: string): Promise<SessionAgents> {
  return (await all())[sessionId] ?? { agents: {}, at: 0 };
}

/** Notes who answered last in a session, and for an outside agent where it goes on. */
export async function noteSessionAgent(sessionId: string, agent: AgentId, conversation?: Omit<OutsideConversation, 'at'>): Promise<void> {
  await fs.mkdir(path.dirname(file()), { recursive: true, mode: 0o700 });
  await withFileLock(file(), async () => {
    const sessions = await all();
    const known = sessions[sessionId];
    // Codoptic's own agent is the usual one: a session no other agent has worked in needs no record.
    if (agent === 'codoptic' && !known) return;
    const at = Date.now();
    sessions[sessionId] = { last: agent, agents: { ...known?.agents, ...(agent !== 'codoptic' && conversation ? { [agent]: { ...conversation, at } } : {}) }, at };
    const kept = Object.entries(sessions).sort(([, a], [, b]) => b.at - a.at).slice(0, KEPT);
    await writeFileAtomic(file(), JSON.stringify(Object.fromEntries(kept)), 0o600);
  });
}
