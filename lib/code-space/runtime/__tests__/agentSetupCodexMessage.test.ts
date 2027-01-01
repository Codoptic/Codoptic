import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadMcpServers } from '../mcp/configFile';
import { scanAgentSetup } from '../agentSetupImport';

// Round six W6.4 (audit A3 F7, disproof D3 F7). The import said Codex's TOML "cannot be read", but the runtime reads a project's
// .codex/config.toml. The note now says what is true: the project file is read when the project runs, the user-level one is not.

let scratch: string;
let root: string;
let home: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codex-msg-'));
  root = path.join(scratch, 'repo');
  home = path.join(scratch, 'home');
  await mkdir(path.join(root, '.codex'), { recursive: true });
  await mkdir(path.join(home, '.codex'), { recursive: true });
  await writeFile(path.join(root, '.codex', 'config.toml'), '[mcp_servers.demo]\ncommand = "/bin/echo"\n');
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('the Codex note in the import', () => {
  it('no longer says a project config.toml cannot be read, because the runtime reads it', async () => {
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    const note = scan.findings.find((line) => line.includes('.codex/config.toml')) ?? '';
    expect(note).not.toContain('cannot read');
    expect(note).toContain('read when the project runs');
    const loaded = await loadMcpServers(root, path.join(scratch, 'none.json'));
    expect(loaded.servers.map((server) => server.name)).toContain('demo');
  });

  it('a user-level Codex config is still named as not read', async () => {
    await writeFile(path.join(home, '.codex', 'config.toml'), '[mcp_servers.other]\ncommand = "/bin/echo"\n');
    const scan = await scanAgentSetup({ root, includeHome: true, homeDir: home });
    expect(scan.findings.some((line) => line.startsWith('~/.codex/config.toml') && line.includes('does not read'))).toBe(true);
  });
});
