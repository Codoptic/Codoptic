/**
 * Connect a tool server by asking. Tic shows the exact local command, asks once (never a standing rule), adds the server to
 * the person's own list, approves that exact definition through Codoptic's existing approval, then lists the tools it can now
 * use. If any step fails the server is taken off the list again. Remote servers and tokens are not taken in chat.
 */
import path from 'node:path';
import { commandProblem, readMcpConfigFile, remoteUrlProblem, type McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import { approveShownMcpServer } from '@/lib/code-space/runtime/mcp/approvalPrompt';
import { isMcpServerApproved } from '@/lib/code-space/runtime/workspaceTrust';
import { addUserServer, removeUserServer, setUserServerDisabled, USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { MCP_SERVER_NAME_PATTERN, mcpServerFingerprint } from '@/lib/code-space/runtime/mcpApproval';
import { mcpTools } from '../connectors/mcp';
import { secretInValue, tokenKeyIn, TOKEN_REFUSAL } from '../connectors/remoteServer';
import { ticRoot } from '../store';
import { object, text, type TicTool, type ToolOutcome } from '../tool';

export interface ConnectDeps {
  /** The person's own list of servers. */
  file: string;
  /** The workspace whose approval counts for Tic's servers. */
  root: string;
  /** Records the person's yes for this exact definition (Codoptic's approval). */
  approve: (root: string, name: string, fingerprint: string) => Promise<boolean>;
  /** Lists the tools the server now offers, once approved. */
  check: (spec: McpServerSpec, root: string) => Promise<string[]>;
  /** Whether a server already on the person's list is approved for Tic's workspace. */
  approved?: (spec: McpServerSpec) => Promise<boolean>;
}

/** The answer when a name is taken: an approved server is connected; one on the list but not approved says where to approve it. */
async function nameTaken(deps: ConnectDeps, spec: McpServerSpec): Promise<ToolOutcome> {
  const approved = deps.approved ? await deps.approved(spec) : false;
  if (approved) return fail(`A server called “${spec.name}” is already connected. Choose another name, or remove it first.`);
  return fail(`A server called “${spec.name}” is already on your list, but it is not approved yet, so Tic cannot use it. Approve it on the Tool servers screen in Codoptic, then ask again.`);
}

export function defaultConnectDeps(): ConnectDeps {
  return {
    file: USER_MCP_FILE(),
    root: path.join(ticRoot(), 'mcp'),
    approve: async (root, name, fingerprint) => (await approveShownMcpServer(root, name, fingerprint)).ok,
    check: async (spec, root) => (await mcpTools({ servers: [spec], approvedRoots: async () => [root] })).map((tool) => tool.spec.name),
    approved: async (spec) => isMcpServerApproved(path.join(ticRoot(), 'mcp'), spec.name, mcpServerFingerprint(spec), spec.scope),
  };
}

const fail = (message: string): ToolOutcome => ({ text: message, failed: true });

/** The longest command and arguments shown and connected. Anything longer is refused, never cut short on screen. */
export const COMMAND_SHOWN_MAX = 400;

/** The exact command, each part quoted on its own line, so a space, quote or line break inside it is visible. */
export function commandShown(command: string, args: readonly string[]): string {
  return ['Command: ' + JSON.stringify(command), ...args.map((arg) => '  ' + JSON.stringify(arg))].join('\n');
}

const tooLong = (command: string, args: readonly string[]): boolean => [command, ...args].join(' ').length > COMMAND_SHOWN_MAX;

/** A remote address: the same list, approval and rollback as a local server. A server that needs a token is taken off the list. */
async function connectRemote(deps: ConnectDeps, name: string, url: string): Promise<ToolOutcome> {
  if (!MCP_SERVER_NAME_PATTERN.test(name)) return fail('Name the server with lower-case letters, digits and dashes.');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return fail('That is not a web address.');
  }
  const refused = remoteUrlProblem(parsed, 'user');
  if (refused) return fail(refused.reason);
  const existing = await readMcpConfigFile(deps.file, 'user');
  const taken = existing.ok ? existing.servers.find((item) => item.name === name) : undefined;
  if (taken) return nameTaken(deps, taken);
  const added = await addUserServer(deps.file, { name, url: parsed.href }).then(() => true, (error: unknown) => (error instanceof Error ? error.message : 'could not add it'));
  if (added !== true) return fail(`The server was not added: ${added}`);
  const rollback = () => removeUserServer(deps.file, name).catch(() => undefined);
  const read = await readMcpConfigFile(deps.file, 'user');
  const spec = read.ok ? read.servers.find((item) => item.name === name) : undefined;
  if (!spec) { await rollback(); return fail('The server could not be read back, so it was not connected.'); }
  if (!(await deps.approve(deps.root, name, mcpServerFingerprint(spec)))) { await rollback(); return fail('Not connected: the approval was not given.'); }
  let tools: string[] = [];
  try {
    tools = await deps.check(spec, deps.root);
  } catch {
    tools = [];
  }
  // No answer: it may need a token. It stays on the list as “Needs a token”, switched off, until the token is typed in Connections.
  if (!tools.length) {
    await setUserServerDisabled(deps.file, name, true).catch(() => undefined);
    return fail(`“${name}” did not answer with any tools. It is kept on the list as “Needs a token” and is not usable yet. Add the token in Connections in the app, then test it.`);
  }
  return { text: `Connected “${name}”. It can now use: ${tools.join(', ')}. Its results count as words from outside, so Tic checks before it acts on them.`, untrusted: true };
}

export function connectServerTools(deps: ConnectDeps = defaultConnectDeps()): TicTool[] {
  const connect: TicTool = {
    spec: {
      name: 'connect_server',
      description: 'Connect a tool server: a program on this Mac (command), or a remote address (url, https). Shows the exact command or address and asks once. A token is never taken here: it is typed in Connections in the app.',
      inputSchema: object({ name: { type: 'string', maxLength: 32 }, command: { type: 'string', maxLength: 400 }, args: { type: 'array', items: { type: 'string' }, maxItems: 20 }, url: { type: 'string', maxLength: 400 } }, ['name']),
    },
    describe: (input) => {
      const name = text(input.name, 32);
      if (tokenKeyIn(input) || secretInValue(input)) return { kind: 'change', once: true, target: name, preview: `Not connected: ${TOKEN_REFUSAL}` };
      const url = typeof input.url === 'string' ? input.url.trim() : '';
      if (url) {
        return { kind: 'change', once: true, target: name, preview: `Connect the “${name}” tool server at ${JSON.stringify(url)}. Its tools run on that host, and what Tic asks it goes there. Tic does not know who makes it. Anything it returns counts as words from outside, so Tic checks before it acts on them. If it needs a token, add it in Connections in the app afterwards.` };
      }
      const command = typeof input.command === 'string' ? input.command.trim() : '';
      const args = Array.isArray(input.args) ? input.args.filter((item): item is string => typeof item === 'string') : [];
      if (tooLong(command, args)) {
        return { kind: 'change', once: true, target: name, preview: `Not connected: the command is longer than ${COMMAND_SHOWN_MAX} characters, so it cannot be shown in full. Make it shorter, or put its settings in a file.` };
      }
      return {
        kind: 'change',
        once: true,
        target: name,
        preview: `Connect the “${name}” tool server. It runs this exact command on your Mac:\n${commandShown(command, args)}\n\nIts tools can do what they are allowed to. Tic does not know who makes it. Anything it returns counts as words from outside.`,
      };
    },
    async run(input) {
      const name = text(input.name, 32);
      if (tokenKeyIn(input) || secretInValue(input)) return fail(TOKEN_REFUSAL);
      const url = typeof input.url === 'string' ? input.url.trim() : '';
      if (url) return connectRemote(deps, name, url);
      const command = typeof input.command === 'string' ? input.command.trim() : '';
      const args = Array.isArray(input.args) ? input.args.filter((item): item is string => typeof item === 'string').slice(0, 20) : [];
      if (!MCP_SERVER_NAME_PATTERN.test(name)) return fail('Name the server with lower-case letters, digits and dashes.');
      const problem = commandProblem(command);
      if (problem) return fail(problem);
      if (tooLong(command, args)) return fail(`The command is longer than ${COMMAND_SHOWN_MAX} characters, so it is not connected.`);
      // A server with this name is the person's own. It is never replaced or removed by a connect: a name in use is refused first.
      const existing = await readMcpConfigFile(deps.file, 'user');
      const taken = existing.ok ? existing.servers.find((item) => item.name === name) : undefined;
      if (taken) return nameTaken(deps, taken);
      const added = await addUserServer(deps.file, { name, command, ...(args.length ? { args } : {}) }).then(() => true, (error: unknown) => (error instanceof Error ? error.message : 'could not add it'));
      if (added !== true) return fail(`The server was not added: ${added}`);
      const rollback = () => removeUserServer(deps.file, name).catch(() => undefined);
      const read = await readMcpConfigFile(deps.file, 'user');
      const spec = read.ok ? read.servers.find((item) => item.name === name) : undefined;
      if (!spec) { await rollback(); return fail('The server could not be read back, so it was not connected.'); }
      if (!(await deps.approve(deps.root, name, mcpServerFingerprint(spec)))) { await rollback(); return fail('Not connected: the approval was not given.'); }
      let tools: string[] = [];
      try {
        tools = await deps.check(spec, deps.root);
      } catch {
        tools = [];
      }
      if (!tools.length) { await rollback(); return fail(`“${name}” did not answer with any tools, so it was taken off the list.`); }
      return { text: `Connected “${name}”. It can now use: ${tools.join(', ')}. Its results count as words from outside, so Tic checks before it acts on them.` };
    },
  };
  return [connect];
}
