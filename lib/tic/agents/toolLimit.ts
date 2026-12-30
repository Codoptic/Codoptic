/**
 * Which tools a scheduled agent run is offered. An agent gets exactly the tools it lists, plus a few basics that only
 * read or tell the person. Any other run, and a Tic without an agent, is unchanged. The loop refuses a call to a tool it
 * did not offer, so this limits what the model can call as well as what it sees.
 */
import { listTics } from '../store';
import type { Via } from '../types';
import { isAgentRun } from './scope';

/** Read-only or messaging tools every scheduled agent run keeps. */
export const AGENT_BASIC_TOOLS: readonly string[] = ['tell_person', 'nothing_to_report', 'list_tasks', 'list_memory', 'list_projects', 'handled_add', 'handled_list'];

/** A test for one tool name: true when a run of this Tic may be offered it. */
export async function agentToolLimit(ticId: string, via: Via): Promise<(name: string) => boolean> {
  if (via !== 'routine') return () => true;
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return () => true;
  // Only the agent’s own runs are limited. Another routine of the same Tic keeps every tool it had.
  if (!isAgentRun(ticId, tic.agent)) return () => true;
  const listed = new Set([...tic.agent.tools, ...AGENT_BASIC_TOOLS]);
  // A server the agent names offers its own tools (named mcp__<server>__<tool>). Each still meets its own approval rule.
  const servers = tic.agent.servers.map((name) => `mcp__${name}__`);
  return (name) => listed.has(name) || servers.some((prefix) => name.startsWith(prefix));
}
