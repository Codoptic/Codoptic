/**
 * The tool servers the person has connected, as the Connections part of the Agents screen shows them: what each is, where it
 * talks, whether it needs a token, and the buttons Test, Remove and (after a token) Test again to repair. Every change goes
 * through the person's own list and the same checks as a connect in chat.
 */
import { defaultConnectDeps } from '../tools/connectServer';
import { readMcpConfigFile, type McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import { removeUserServer, USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { bearerReference } from '@/lib/code-space/runtime/mcp/secretRefs';

export interface ConnectionView {
  name: string;
  kind: 'remote' | 'local';
  /** The address it talks to, or the program it runs, shown exactly. */
  where: string;
  /** True when a token is kept for it in the keychain. */
  hasToken: boolean;
  /** A remote server that has not answered and has no token yet: kept on the list, not usable, until the token is typed. */
  needsToken: boolean;
}

export function connectionOf(spec: McpServerSpec): ConnectionView {
  if (spec.transport === 'http') {
    const hasToken = spec.headers?.Authorization === bearerReference(spec.name);
    return { name: spec.name, kind: 'remote', where: spec.url, hasToken, needsToken: !hasToken && spec.disabled === true };
  }
  return { name: spec.name, kind: 'local', where: [spec.command, ...(spec.args ?? [])].join(' '), hasToken: false, needsToken: false };
}

export async function listConnections(file = USER_MCP_FILE()): Promise<ConnectionView[]> {
  const read = await readMcpConfigFile(file, 'user');
  return read.ok ? read.servers.map(connectionOf) : [];
}

/** Test: connects to the server only to ask which tools it offers. Nothing is changed on the list. */
export async function testConnection(name: string, file = USER_MCP_FILE()): Promise<{ ok: true; tools: string[] } | { ok: false; reason: string }> {
  const read = await readMcpConfigFile(file, 'user');
  const spec = read.ok ? read.servers.find((item) => item.name === name) : undefined;
  if (!spec) return { ok: false, reason: `No server called “${name}” is connected.` };
  const deps = defaultConnectDeps();
  try {
    const tools = await deps.check(spec, deps.root);
    if (tools.length) return { ok: true, tools };
  } catch {
    // Reported below in plain words.
  }
  const remote = spec.transport === 'http';
  return { ok: false, reason: remote && !connectionOf(spec).hasToken ? 'It did not answer. If it needs a token, add it below, then test again.' : 'It did not answer with any tools. Check that it is running, then test again.' };
}

export async function removeConnection(name: string, file = USER_MCP_FILE()): Promise<void> {
  await removeUserServer(file, name);
}
