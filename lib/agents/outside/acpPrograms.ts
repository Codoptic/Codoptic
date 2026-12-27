import type { AcpAgentId } from './types';

/**
 * The agents that speak the Agent Client Protocol: how each is started as a server, and the little that sets it apart. Everything
 * else about them is in acp.ts. Programs and arguments are from the protocol's own registry (27 Dec 2026) and each program's help.
 */
export interface AcpProgram {
  id: string;
  name: string;
  /** Names of the program, first choice first. An absolute path is taken as it is. */
  programs: string[];
  /** Arguments that start it as a server. */
  args: string[];
  /** What the person runs in Terminal to sign in. */
  signIn: string;
  /** Its own no-questions switch. Without one, each request it makes is granted instead. */
  fullArgs?: string[];
  /** Said before `args` whatever the access: it works in a folder the person already chose in Codoptic. */
  leadArgs?: string[];
  /** The sign-in it already holds, to be named before a session can start. Never a method that opens a browser. */
  held?: string[];
  /** Says whether someone is signed in without starting a session: exit code 0 and none of these words. */
  signedInCheck?: { args: string[]; notWhen: string };
}

export const ACP_PROGRAMS: Record<AcpAgentId, AcpProgram> = {
  cursor: { id: 'cursor', name: 'Cursor', programs: ['cursor-agent'], leadArgs: ['--trust'], fullArgs: ['--force'], args: ['acp'], signIn: 'cursor-agent login', held: ['cursor_login'], signedInCheck: { args: ['status'], notWhen: 'Not logged in' } },
  grok: { id: 'grok', name: 'Grok Build', programs: ['grok'], fullArgs: ['--always-approve'], args: ['agent', 'stdio'], signIn: 'grok login', held: ['cached_token', 'xai.api_key'] },
  copilot: { id: 'copilot', name: 'GitHub Copilot', programs: ['copilot'], fullArgs: ['--allow-all'], args: ['--acp'], signIn: 'copilot login' },
  gemini: { id: 'gemini', name: 'Gemini CLI', programs: ['gemini'], fullArgs: ['--approval-mode', 'yolo'], args: ['--acp'], signIn: 'gemini' },
  goose: { id: 'goose', name: 'Goose', programs: ['goose'], args: ['acp'], signIn: 'goose configure' },
  kilo: { id: 'kilo', name: 'Kilo Code', programs: ['kilo'], args: ['acp'], signIn: 'kilo auth login' },
  kimi: { id: 'kimi', name: 'Kimi', programs: ['kimi'], args: ['acp'], signIn: 'kimi login' },
  qwen: { id: 'qwen', name: 'Qwen Code', programs: ['qwen'], args: ['--acp'], signIn: 'qwen' },
  cline: { id: 'cline', name: 'Cline', programs: ['cline'], args: ['--acp'], signIn: 'cline auth' },
  kiro: { id: 'kiro', name: 'Kiro', programs: ['kiro-cli'], args: ['acp'], signIn: 'kiro-cli login' },
  droid: { id: 'droid', name: 'Factory Droid', programs: ['droid'], args: ['exec', '--output-format', 'acp'], signIn: 'droid' },
  auggie: { id: 'auggie', name: 'Augment', programs: ['auggie'], args: ['--acp'], signIn: 'auggie login' },
  vibe: { id: 'vibe', name: 'Mistral Vibe', programs: ['vibe-acp'], args: [], signIn: 'vibe --setup' },
};
