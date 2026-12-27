import { ACP_AGENTS, type AcpAgentId, type OutsideAgent, type OutsideAgentId, type OwnAgentId } from './types';

const speaksAcp = (id: OutsideAgentId): id is AcpAgentId => (ACP_AGENTS as readonly string[]).includes(id);
const made = new Map<AcpAgentId, OutsideAgent>();

/** The other agents, each loaded when it is first used. */
export async function outsideAgent(id: OutsideAgentId): Promise<OutsideAgent> {
  if (speaksAcp(id)) {
    const [{ acpAgent }, { ACP_PROGRAMS }] = await Promise.all([import('./acp'), import('./acpPrograms')]);
    if (!made.has(id)) made.set(id, acpAgent(ACP_PROGRAMS[id]));
    return made.get(id)!;
  }
  switch (id) {
    case 'claude-code': return (await import('./claudeCode')).claudeCode;
    case 'codex': return (await import('./codex')).codex;
    case 'antigravity': return (await import('./antigravity')).antigravity;
    case 'opencode': return (await import('./opencode')).opencode;
    default: {
      const [{ acpAgent }, { ownProgram }] = await Promise.all([import('./acp'), import('./ownAgents')]);
      return acpAgent(ownProgram(id as OwnAgentId));
    }
  }
}
