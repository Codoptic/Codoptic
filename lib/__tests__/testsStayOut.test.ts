// @vitest-environment node
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { defaultTokenStore } from '@/lib/code-space/runtime/mcp/oauth';
import { USER_MCP_FILE } from '@/lib/code-space/runtime/mcp/userServers';

it('gives tests their own server list, sign-ins and approvals, never the ones in the home folder', () => {
  expect(defaultTokenStore).toBeDefined();
  const home = path.join(os.homedir(), '.codoptic');
  for (const file of [USER_MCP_FILE(), process.env.CODOPTIC_MCP_TOKEN_STORE!, process.env.CODOPTIC_TRUST_FILE!, process.env.CODOPTIC_STATE_DIR!]) {
    expect(path.relative(home, file).startsWith('..')).toBe(true);
  }
});
