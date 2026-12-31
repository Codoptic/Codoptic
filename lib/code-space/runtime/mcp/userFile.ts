import os from 'node:os';
import path from 'node:path';

/** The person's own list of tool servers, used in every project. A test names its own file, so it never touches the real one. */
export const USER_MCP_FILE = (): string => process.env.CODOPTIC_USER_MCP_FILE || path.join(os.homedir(), '.codoptic', 'mcp.json');
