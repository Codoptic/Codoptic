import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadMcpServers } from '../mcp/configFile';
import { startRunMcp } from '../mcp/runtime';
import { mcpServerFingerprint } from '../mcpApproval';
import { commandsForProject } from '../projectCommands';
import { grantMcpServerApproval } from '../workspaceTrust';

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-listed-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(scratch, 'state'));
  vi.stubEnv('CODOPTIC_TRUST_FILE', path.join(scratch, 'trust.json'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(scratch, { recursive: true, force: true });
});

// A folder with no instruction file counted as trusted when a run started its servers, and as untrusted when the / list read them.
it('lists the prompts of an approved server in a folder that has no instruction file', async () => {
  const root = path.join(scratch, 'repo');
  await mkdir(root);
  const fixture = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
  await writeFile(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { desk: { command: process.execPath, args: [fixture], env: { FIXTURE_RESOURCES: '1' } } } }));
  const spec = (await loadMcpServers(root)).servers.find((server) => server.name === 'desk')!;
  await grantMcpServerApproval(root, 'desk', mcpServerFingerprint(spec));
  const run = await startRunMcp(root, true, undefined, { servers: [spec] });
  await run.manager.close();
  expect((await commandsForProject(root)).commands.find((command) => command.name === 'desk:review')).toMatchObject({ origin: 'mcp', argumentHint: 'focus=…' });
});
