/**
 * What an agreement covers, computed in code. A send is covered only when it comes from one of the agent's own runs:
 * one of its routines, or a watch start of that agent, and only inside a scheduled occurrence. The fingerprint also
 * holds what each skill says and what each server is, so changing either asks again.
 */
import { createHash } from 'node:crypto';
import { readMcpConfigFile } from '@/lib/code-space/runtime/mcp/configFile';
import { mcpServerFingerprint } from '@/lib/code-space/runtime/mcpApproval';
import { USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { listSkills, renderSkill } from '../skills';
import type { AgentFile } from './agentFile';
import { routineIdsOf } from './agentRoutine';
import { fingerprintAgent } from './grants';
import { currentOccurrence, currentRoutine, watchRunId } from './occurrence';

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** True when the current run is one of this agent's own scheduled runs. */
export function isAgentRun(ticId: string, agent: { starts: string[]; routineIds?: string[]; routineId?: string }): boolean {
  if (currentOccurrence() === undefined) return false;
  const routine = currentRoutine();
  if (!routine) return false;
  if (routineIdsOf(agent as Parameters<typeof routineIdsOf>[0]).includes(routine)) return true;
  return routine === watchRunId(ticId) && agent.starts.some((start) => start.startsWith('watch '));
}

/** The fingerprint an agreement is bound to: the agent's shape, the text of each skill it uses, and each server's own shape. */
export async function grantFingerprint(ticId: string, agent: AgentFile, about = '', mcpFile = USER_MCP_FILE()): Promise<string> {
  const skills = (await listSkills(ticId))
    .filter((skill) => agent.skills.some((wanted) => wanted.trim().toLowerCase() === skill.id.toLowerCase() || wanted.trim().toLowerCase() === skill.name.toLowerCase()))
    .map((skill) => `${skill.id}:${sha(renderSkill(skill))}`)
    .sort();
  const servers: string[] = [];
  if (agent.servers.length) {
    const read = await readMcpConfigFile(mcpFile, 'user');
    for (const name of [...agent.servers].sort()) {
      const spec = read.ok ? read.servers.find((item) => item.name === name) : undefined;
      servers.push(`${name}:${spec ? mcpServerFingerprint(spec) : 'missing'}`);
    }
  }
  const base = fingerprintAgent(agent, about);
  // An agent with no skills or servers keeps the plain fingerprint, so agreements made before these were bound still hold.
  if (!skills.length && !servers.length) return base;
  return sha(JSON.stringify({ base, skills, servers }));
}
