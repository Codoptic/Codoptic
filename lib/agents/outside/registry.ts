import type { AgentId, OutsideAgent, OutsideAgentId } from './types';

/** The other agents, each loaded when it is first used. */
export async function outsideAgent(id: OutsideAgentId): Promise<OutsideAgent> {
  switch (id) {
    case 'claude-code': return (await import('./claudeCode')).claudeCode;
    case 'codex': return (await import('./codex')).codex;
    case 'antigravity': return (await import('./antigravity')).antigravity;
    case 'opencode': return (await import('./opencode')).opencode;
  }
}

export const AGENT_NAMES: Record<AgentId, string> = { codoptic: 'Codoptic', 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };
