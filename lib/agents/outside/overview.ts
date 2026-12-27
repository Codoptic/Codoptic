import { processShared } from '@/lib/processShared';
import { knownAllowance, noteAllowance } from './allowances';
import { outsideAgent } from './registry';
import { OUTSIDE_AGENTS, type Allowance, type OutsideAgentId, type OutsideStatus } from './types';

/** One of the other agents, for the picker and for Settings. */
export interface AgentView extends OutsideStatus {
  id: OutsideAgentId;
  name: string;
  models: Array<{ id: string; name: string }>;
  /** The newest its program reported; `readAt` says when. */
  allowance?: Allowance;
}

/** Asking starts each program for a moment, so an answer is used again for a while. */
const FRESH_MS = 5 * 60_000;
const cache = processShared<{ at: number; views: Promise<AgentView[]> | null }>('outside.overview', () => ({ at: 0, views: null }));

async function view(id: OutsideAgentId): Promise<AgentView> {
  const agent = await outsideAgent(id);
  const status = await agent.status().catch((): OutsideStatus => ({ installed: true, signedIn: null, problem: `${agent.name} did not answer.` }));
  const usable = status.installed && status.signedIn !== false;
  const [models, allowance] = usable ? await Promise.all([agent.models().catch(() => []), agent.allowance().catch(() => null)]) : [[], null];
  if (allowance) await noteAllowance(id, allowance);
  return { ...status, id, name: agent.name, models };
}

/** Every agent, installed or not. `again` asks the programs now, after the person has signed in or installed one. */
export async function agentsView(again = false, now = Date.now()): Promise<AgentView[]> {
  if (!cache.views || again || now - cache.at > FRESH_MS) {
    cache.at = now;
    const views = Promise.all(OUTSIDE_AGENTS.map(view));
    cache.views = views;
    views.catch(() => { if (cache.views === views) cache.views = null; });
  }
  // A run may have reported a newer allowance since.
  return (await cache.views).map((item) => ({ ...item, allowance: knownAllowance(item.id) }));
}
