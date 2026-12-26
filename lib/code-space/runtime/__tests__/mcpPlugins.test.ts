import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPluginServers, approvePlugin, readPlugins, revokePlugin } from '../mcp/plugins';
import { mcpServerFingerprint } from '../mcpApproval';
import { isMcpServerApproved } from '../workspaceTrust';
import { expandServerSpec, type McpServerSpec } from '../mcp/configFile';
import { resolveAgents } from '../customAgents';
import { resolveCommands } from '../customCommands';
import { resolveDiskSkills } from '../skillLoader';

// Item 8: Claude-format plugins are read as data from ~/.codoptic/plugins and a project's .claude/plugins or .codoptic/plugins. Their
// servers run only after the person approves that folder's exact files. Throwaway folders only: the person's real ~/.claude is never read.

const FIXTURE = path.join(process.cwd(), 'lib/code-space/runtime/mcp/__fixtures__/stdioServer.mjs');
const originalTrust = process.env.CODOPTIC_TRUST_FILE;
let scratch: string;
let root: string;
let userFile: string;
let plugin: string;

async function write(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'codoptic-plugins-'));
  root = path.join(scratch, 'repo');
  await mkdir(root, { recursive: true });
  userFile = path.join(scratch, 'home', '.codoptic', 'mcp.json');
  process.env.CODOPTIC_TRUST_FILE = path.join(scratch, 'home', 'trust.json');
  plugin = path.join(scratch, 'home', '.codoptic', 'plugins', 'tools');
  await write(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'tools' }));
  await write(path.join(plugin, 'skills', 'lint', 'SKILL.md'), '# lint');
  await write(path.join(plugin, 'commands', 'fmt.md'), 'format');
  await write(path.join(plugin, 'agents', 'rev.md'), 'review');
  // The nested hooks.json form: events under "hooks", each with its own hook list.
  await write(path.join(plugin, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } }));
  await copyFile(FIXTURE, path.join(plugin, 'server.mjs'));
  await write(path.join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { fx: { command: process.execPath, args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'], env: { FIXTURE_MODE: 'benign' } } } }));
});

afterEach(async () => {
  if (originalTrust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = originalTrust;
  await rm(scratch, { recursive: true, force: true });
});

async function digestOf(): Promise<string> {
  const report = (await readPlugins(root, userFile)).find((item) => item.report.name === 'tools');
  if (!report) throw new Error('plugin not read');
  return report.report.digest;
}

describe('plugin reader (item 8)', () => {
  it('lists what the plugin adds, namespaced, and nothing runs before approval', async () => {
    const read = (await readPlugins(root, userFile)).find((item) => item.report.name === 'tools');
    expect(read?.report).toMatchObject({ name: 'tools', source: 'user', skills: ['lint'], commands: ['fmt'], agents: ['rev'], hookEvents: ['PostToolUse'], servers: ['tools-fx'], approved: false, problems: [] });
    expect((await loadPluginServers(root, userFile)).servers).toEqual([]);
  });

  it('reads only the three folders: a plugin folder elsewhere in the project is not listed', async () => {
    await write(path.join(root, 'plugins', 'other', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'other' }));
    const names = (await readPlugins(root, userFile)).map((item) => item.report.name);
    expect(names).toEqual(['tools']);
  });

  it('reads a project plugin from .claude/plugins as well', async () => {
    await write(path.join(root, '.claude', 'plugins', 'proj', 'skills', 's', 'SKILL.md'), 'x');
    const found = (await readPlugins(root, userFile)).find((item) => item.report.name === 'proj');
    expect(found?.report).toMatchObject({ source: 'project', skills: ['s'] });
  });

  it('refuses a plugin that holds a symlink, and approval is refused for it', async () => {
    await symlink(path.join(scratch, 'elsewhere'), path.join(plugin, 'skills', 'link'));
    const read = (await readPlugins(root, userFile)).find((item) => item.report.name === 'tools');
    expect(read?.report.problems.some((problem) => problem.includes('symlink'))).toBe(true);
    const digest = read?.report.digest ?? '';
    expect(await approvePlugin(root, 'tools', digest, userFile)).toMatchObject({ ok: false, code: 'plugin_invalid' });
  });
});

describe('plugin approval by content (item 8)', () => {
  it('leaves the rest of a repository alone when the plugin starts no program, and reads it whole when it does', async () => {
    await mkdir(path.join(plugin, 'docs'));
    await symlink('/etc/hosts', path.join(plugin, 'docs', 'link'));
    const program = (await readPlugins(root, userFile))[0]!;
    expect(program.incomplete).toBe(true);
    await rm(path.join(plugin, '.mcp.json'));
    const texts = (await readPlugins(root, userFile))[0]!;
    expect(texts.report).toMatchObject({ skills: ['lint'], problems: [] });
    expect([...texts.files.keys()].some((file) => file.startsWith('docs/') || file === 'server.mjs')).toBe(false);
  });

  it('approves the digest the person saw, starts the servers with the plugin folder resolved, and approves each server', async () => {
    const digest = await digestOf();
    expect(await approvePlugin(root, 'tools', digest, userFile)).toEqual({ ok: true });
    const { servers } = await loadPluginServers(root, userFile);
    expect(servers.map((server) => server.name)).toEqual(['tools-fx']);
    const args = (servers[0] as { args: string[] }).args;
    expect(args[0]).toBe(path.join(plugin, 'server.mjs'));
    expect(args.join(' ')).not.toContain('${');
    expect(servers[0]?.scope).toBe('plugin');
    expect(await isMcpServerApproved(root, 'tools-fx', mcpServerFingerprint(servers[0] as McpServerSpec))).toBe(true);
  });

  it('refuses an approval at a digest the person was not shown, and asks again after a file changes', async () => {
    const shown = await digestOf();
    await write(path.join(plugin, 'skills', 'lint', 'SKILL.md'), '# lint, changed');
    expect(await approvePlugin(root, 'tools', shown, userFile)).toMatchObject({ ok: false, code: 'plugin_changed' });
    const read = (await readPlugins(root, userFile)).find((item) => item.report.name === 'tools');
    expect(read?.report.approved).toBe(false);
    expect(read?.report.digest).not.toBe(shown);
  });

  it('turning a plugin off clears its approval and the approval of its servers', async () => {
    const digest = await digestOf();
    await approvePlugin(root, 'tools', digest, userFile);
    const { servers } = await loadPluginServers(root, userFile);
    const first = servers[0];
    expect(first).toBeDefined();
    expect(await revokePlugin(root, 'tools', userFile)).toEqual({ ok: true });
    expect((await loadPluginServers(root, userFile)).servers).toEqual([]);
    expect(await isMcpServerApproved(root, 'tools-fx', mcpServerFingerprint(first as McpServerSpec))).toBe(false);
  });

  it('writes nothing into the plugin folder, and keeps the trust record outside the project', async () => {
    const before = await readFile(path.join(plugin, '.mcp.json'), 'utf8');
    await approvePlugin(root, 'tools', await digestOf(), userFile);
    expect(await readFile(path.join(plugin, '.mcp.json'), 'utf8')).toBe(before);
    expect(process.env.CODOPTIC_TRUST_FILE?.startsWith(root)).toBe(false);
  });
});

describe('a plugin that cannot be read whole, or whose bytes change', () => {
  it('asks again when a program changes in bytes that decode to the same text', async () => {
    await writeFile(path.join(plugin, 'tool.bin'), Buffer.from([0xff, 0xfe, 0x80]));
    const before = await digestOf();
    await writeFile(path.join(plugin, 'tool.bin'), Buffer.from([0xfe, 0xff, 0x81]));
    expect(await digestOf()).not.toBe(before);
  });

  it('stops using an approved plugin that gains a symlink, although no file changed', async () => {
    await approvePlugin(root, 'tools', await digestOf(), userFile);
    await symlink(path.join(scratch, 'elsewhere'), path.join(plugin, 'extra'));
    expect((await loadPluginServers(root, userFile)).servers).toEqual([]);
  });

  it('refuses a folder over the size limit, as its digest would not cover the rest', async () => {
    await writeFile(path.join(plugin, 'big.bin'), Buffer.alloc(21 * 1024 * 1024));
    expect(await approvePlugin(root, 'tools', await digestOf(), userFile)).toMatchObject({ ok: false, code: 'plugin_invalid' });
  });
});

describe("a plugin's skills, commands and agents", () => {
  const beside = (name: string) => path.join(path.dirname(userFile), name);
  const all = async () => ({
    skills: (await resolveDiskSkills({ projectRoot: root, projectTrusted: false, userRoot: beside('skills') })).skills,
    commands: (await resolveCommands({ projectRoot: root, projectTrusted: false, userRoot: beside('commands') })).commands,
    agents: (await resolveAgents({ projectRoot: root, projectTrusted: false, userRoot: beside('agents') })).agents,
  });

  it('are used only once the plugin is approved, under the plugin name, with Claude tool names changed', async () => {
    await write(path.join(plugin, 'skills', 'lint', 'SKILL.md'), '---\nname: lint\ndescription: Lints.\n---\nRun ${CLAUDE_PLUGIN_ROOT}/lint.sh');
    await write(path.join(plugin, 'commands', 'fmt.md'), 'Format $ARGUMENTS');
    await write(path.join(plugin, 'agents', 'rev.md'), '---\nname: rev\ndescription: Reviews.\ntools: Read, Grep\n---\nReview it.');
    expect(await all()).toEqual({ skills: [], commands: [], agents: [] });
    await approvePlugin(root, 'tools', await digestOf(), userFile);
    const used = await all();
    expect(used.skills.map((skill) => skill.id)).toEqual(['tools-lint']);
    expect(used.skills[0]?.body).toContain(`${plugin}/lint.sh`);
    expect(used.commands.map((command) => command.name)).toEqual(['tools-fmt']);
    expect(used.agents[0]).toMatchObject({ name: 'tools-rev', tools: expect.arrayContaining(['search_text']) });
  });
});

describe("Codoptic's own keys", () => {
  const spec = (scope: McpServerSpec['scope']) => ({ transport: 'http', name: 's', scope, url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${OPENAI_API_KEY_2}' }, timeoutMs: 1000 }) as McpServerSpec;
  it('are given only to a server the person added themself', () => {
    const env = { OPENAI_API_KEY_2: 'value-under-test' };
    expect(expandServerSpec(spec('user'), env)).toMatchObject({ ok: true });
    for (const scope of ['project', 'plugin'] as const) {
      const refused = expandServerSpec(spec(scope), env);
      expect(refused).toMatchObject({ ok: false, code: 'mcp_env_denied' });
      expect(JSON.stringify(refused)).not.toContain('value-under-test');
    }
  });
});
