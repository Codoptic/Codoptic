import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { projectStateBase } from '@/lib/code-space/projectStateDir';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { processShared } from '@/lib/processShared';
import { knownAllowance, noteAllowance } from './allowances';
import { ownAgents } from './ownAgents';
import { outsideAgent } from './registry';
import { asOutsideAgent, OUTSIDE_AGENTS, type Allowance, type OutsideAgentId, type OutsideStatus } from './types';

/** One of the other agents, for the picker and for Settings. */
export interface AgentView extends OutsideStatus {
  id: OutsideAgentId;
  name: string;
  models: Array<{ id: string; name: string }>;
  /** The newest its program reported; `readAt` says when. */
  allowance?: Allowance;
}

/** Asking starts each program, which takes up to a quarter of a minute, so the last answer is shown at once and asked for again behind it. */
const FRESH_MS = 5 * 60_000;
const file = () => path.join(projectStateBase(), '_outside', 'agents.json');
const memory = processShared<{ at: number; views: AgentView[] | null; asking: Promise<AgentView[]> | null }>('outside.overview', () => ({ at: 0, views: null, asking: null }));

function lastKnown(): AgentView[] | null {
  try {
    const value: unknown = JSON.parse(readFileSync(file(), 'utf8'));
    return Array.isArray(value) ? value.filter((item: AgentView) => asOutsideAgent(item?.id) && Array.isArray(item.models)) : null;
  } catch {
    return null;
  }
}

async function view(id: OutsideAgentId): Promise<AgentView> {
  const agent = await outsideAgent(id);
  const status = await agent.status().catch((): OutsideStatus => ({ installed: true, signedIn: null, problem: `${agent.name} did not answer.` }));
  const usable = status.installed && status.signedIn !== false;
  const [models, allowance] = usable ? await Promise.all([agent.models().catch(() => []), agent.allowance().catch(() => null)]) : [[], null];
  if (allowance) await noteAllowance(id, allowance);
  return { ...status, id, name: agent.name, models };
}

async function save(views: AgentView[]): Promise<void> {
  mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file(), JSON.stringify(views), 0o600).catch((error: unknown) => console.error('[agents] not saved', error instanceof Error ? error.message : 'failed'));
}

function ask(now: number): Promise<AgentView[]> {
  const asking = Promise.all([...OUTSIDE_AGENTS, ...ownAgents().map((item) => item.id)].map(view)).then(async (views) => {
    // A later question may have been answered first.
    if (memory.asking !== asking) return views;
    Object.assign(memory, { at: now, views, asking: null });
    await save(views);
    return views;
  }).catch((error: unknown) => {
    if (memory.asking === asking) memory.asking = null;
    throw error;
  });
  return (memory.asking = asking);
}

/** The list after the person added or removed one. Only the new one is asked: asking them all took half a minute, with the old list still on the page. */
export async function agentsAfter(change: { added: OutsideAgentId } | { removed: string }): Promise<AgentView[]> {
  const known = memory.views ?? lastKnown();
  if (!known) return agentsView(true);
  const one = 'added' in change ? await view(change.added) : null;
  // A question sent before this change would bring the old list back.
  memory.asking = null;
  const gone = 'added' in change ? change.added : change.removed;
  memory.views = [...(memory.views ?? known).filter((item) => item.id !== gone), ...(one ? [one] : [])];
  await save(memory.views);
  return memory.views.map((item) => ({ ...item, allowance: knownAllowance(item.id) }));
}

/** Every agent, installed or not. `again` asks the programs now, after the person has signed in or installed one. */
export async function agentsView(again = false, now = Date.now()): Promise<AgentView[]> {
  memory.views ??= lastKnown();
  let views = memory.views;
  if (again) views = await ask(now);
  else if (!views || now - memory.at > FRESH_MS) {
    const asking = memory.asking ?? ask(now);
    if (views) asking.catch((error: unknown) => console.error('[agents] not asked', error instanceof Error ? error.message : 'failed'));
    else views = await asking;
  }
  // A run may have reported a newer allowance since.
  return views.map((item) => ({ ...item, allowance: knownAllowance(item.id) }));
}
