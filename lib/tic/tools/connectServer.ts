/**
 * Connect a tool server by asking. Tic shows the exact local command, asks once (never a standing rule), adds the server to
 * the person's own list, approves that exact definition through Codoptic's existing approval, then lists the tools it can now
 * use. If any step fails the server is taken off the list again. Remote servers and tokens are not taken in chat.
 */
import path from 'node:path';
import { commandProblem, readMcpConfigFile, type McpServerSpec } from '@/lib/code-space/runtime/mcp/configFile';
import { approveShownMcpServer } from '@/lib/code-space/runtime/mcp/approvalPrompt';
import { addUserServer, removeUserServer, USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';
import { MCP_SERVER_NAME_PATTERN, mcpServerFingerprint } from '@/lib/code-space/runtime/mcpApproval';
import { mcpTools } from '../connectors/mcp';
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
}

export function defaultConnectDeps(): ConnectDeps {
  return {
    file: USER_MCP_FILE(),
    root: path.join(ticRoot(), 'mcp'),
    approve: async (root, name, fingerprint) => (await approveShownMcpServer(root, name, fingerprint)).ok,
    check: async (spec, root) => (await mcpTools({ servers: [spec], approvedRoots: async () => [root] })).map((tool) => tool.spec.name),
  };
}

const fail = (message: string): ToolOutcome => ({ text: message, failed: true });

export function connectServerTools(deps: ConnectDeps = defaultConnectDeps()): TicTool[] {
  const connect: TicTool = {
    spec: {
      name: 'connect_server',
      description: 'Connect a tool server that runs a program on this Mac. Shows the exact command and asks once. Remote servers are not taken here.',
      inputSchema: object({ name: { type: 'string', maxLength: 32 }, command: { type: 'string', maxLength: 400 }, args: { type: 'array', items: { type: 'string' }, maxItems: 20 } }, ['name', 'command']),
    },
    describe: (input) => {
      const name = text(input.name, 32);
      const command = text(input.command, 400);
      const args = Array.isArray(input.args) ? input.args.filter((item): item is string => typeof item === 'string') : [];
      return {
        kind: 'change',
        once: true,
        target: name,
        preview: `Connect the “${name}” tool server. It runs this command on your Mac:\n${[command, ...args].join(' ')}\n\nIts tools can do what they are allowed to. Tic does not know who makes it. Anything it returns counts as words from outside.`,
      };
    },
    async run(input) {
      const name = text(input.name, 32);
      const command = text(input.command, 400);
      const args = Array.isArray(input.args) ? input.args.filter((item): item is string => typeof item === 'string').slice(0, 20) : [];
      if (!MCP_SERVER_NAME_PATTERN.test(name)) return fail('Name the server with lower-case letters, digits and dashes.');
      const problem = commandProblem(command);
      if (problem) return fail(problem);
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
