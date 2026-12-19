import { loadMcpServers } from './configFile';
import { McpManager } from './manager';

/**
 * Starts the MCP servers for one run (MCP audit section 4 and F15). Only the project's and the user's configuration
 * files are read, strictly. A server starts only when the caller says the workspace is trusted and that server is
 * approved; the caller closes the returned manager when the run ends.
 */
export async function startRunMcp(
  root: string,
  workspaceTrusted: boolean,
  userFile?: string,
): Promise<{ manager: McpManager; findings: string[] }> {
  const { servers, findings } = await loadMcpServers(root, userFile);
  const manager = new McpManager({ root, workspaceTrusted, servers });
  await manager.prepare();
  return { manager, findings };
}
