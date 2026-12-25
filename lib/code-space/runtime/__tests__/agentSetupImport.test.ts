// @vitest-environment node
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convertClaudeAgentFile, importAgentSetup, planMcpServer, scanAgentSetup, scrubSecrets, SECRET_REMOVED, type ImportCandidate } from '../agentSetupImport';
import { parseAgentFile } from '../customAgents';

import { parseMcpConfig } from '../mcp/configFile';
import { mcpServerFingerprint } from '../mcpApproval';
import { isMcpServerApproved } from '../workspaceTrust';

let work: string;
let root: string;
let home: string;
const saved = { trust: process.env.CODOPTIC_TRUST_FILE, state: process.env.CODOPTIC_STATE_DIR };

async function put(file: string, text: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

beforeEach(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'agent-setup-'));
  root = path.join(work, 'repo');
  home = path.join(work, 'home');
  process.env.CODOPTIC_TRUST_FILE = path.join(work, 'trust.json');
  process.env.CODOPTIC_STATE_DIR = path.join(work, 'state');
  await mkdir(root, { recursive: true });
  await put(path.join(root, '.claude/skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: Use when deploying\n---\nRun the steps. Key sk-ant-abcdefghijklmnop1234 here.');
  await put(path.join(root, '.claude/skills/bad/SKILL.md'), '---\nname: other\ndescription: Wrong name\n---\nBody');
  await put(path.join(root, '.claude/agents/reviewer.md'), '---\ndescription: Reviews code\ntools: Read, Grep\n---\nReview it.');
  await put(path.join(root, '.claude/agents/planner.md'), '---\ndescription: Plans work\n---\nPlan it.');
  await put(path.join(root, '.claude/commands/fix.md'), '---\ndescription: Fix a bug\n---\nFix $ARGUMENTS');
  await put(
    path.join(root, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        'local-db': { command: '/usr/local/bin/db-mcp', args: ['--api-key', 'SECRET_VALUE_123', '--port', '5000'], env: { DB_PASSWORD: 'SECRET_VALUE_456' } },
        remote: { url: 'https://mcp.example.com/v1?token=SECRET_VALUE_789', headers: { Authorization: 'Bearer SECRET_VALUE_000' } },
        bad_name: { command: '/usr/bin/x' },
      },
    }),
  );
  await put(path.join(root, '.codex/config.toml'), 'model = "x"');
  await put(path.join(work, 'outside.md'), '---\ndescription: Outside\n---\nOUTSIDE SECRET TEXT');
  await symlink(path.join(work, 'outside.md'), path.join(root, '.claude/commands/linked.md'));
  await put(path.join(home, '.claude/skills/homeskill/SKILL.md'), '---\nname: homeskill\ndescription: Mine\n---\nHome body');
  await put(path.join(home, '.codex/auth.json'), '{"token":"SECRET_AUTH"}');
});

afterEach(async () => {
  if (saved.trust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved.trust;
  if (saved.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved.state;
  await rm(work, { recursive: true, force: true });
});

const byName = (items: Array<{ candidate: ImportCandidate }>, name: string) => items.find((item) => item.candidate.name === name)?.candidate;

describe('scanAgentSetup', () => {
  it('lists the project items with names and descriptions, and never a secret value', async () => {
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    expect(byName(scan.items, 'deploy')).toMatchObject({ kind: 'skill', sourceTool: 'claude', scope: 'project', sourcePath: '.claude/skills/deploy/SKILL.md', description: 'Use when deploying', exists: false });
    expect(byName(scan.items, 'planner')).toMatchObject({ kind: 'agent', description: 'Plans work' });
    expect(byName(scan.items, 'fix')).toMatchObject({ kind: 'command', description: 'Fix a bug' });
    const candidates = JSON.stringify(scan.items.map((item) => item.candidate));
    expect(candidates).not.toContain('SECRET_VALUE');
    expect(candidates).not.toContain('sk-ant-abcdefghijklmnop1234');
    expect(candidates).not.toContain('OUTSIDE SECRET TEXT');
  });

  it('shows MCP servers with the names of the values to set, not the values', async () => {
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    const local = byName(scan.items, 'local-db')?.mcp;
    expect(local).toMatchObject({ transport: 'stdio', target: '/usr/local/bin/db-mcp' });
    expect(local?.args).toEqual(['--api-key', '<API_KEY>', '--port', '5000']);
    expect(local?.setNames).toEqual(expect.arrayContaining(['API_KEY', 'DB_PASSWORD']));
    const remote = byName(scan.items, 'remote')?.mcp;
    expect(remote).toMatchObject({ transport: 'http', target: 'https://mcp.example.com/v1' });
    expect(remote?.setNames).toContain('Authorization');
  });

  it('refuses what it cannot read, with a reason, and says why in the findings', async () => {
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    expect(byName(scan.items, 'reviewer')?.problem).toBeUndefined();
    expect(byName(scan.items, 'planner')?.problem).toBeUndefined();
    expect(byName(scan.items, 'bad')?.problem).toContain('does not match the folder name');
    expect(byName(scan.items, 'bad_name')?.problem).toContain('underscores');
    expect(byName(scan.items, 'linked')?.problem).toContain('symlink');
    expect(scan.findings.join('\n')).toContain('.codex/config.toml');
  });

  it('looks in the home folder only when asked, and never reads credential files', async () => {
    const without = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    expect(byName(without.items, 'homeskill')).toBeUndefined();
    const withHome = await scanAgentSetup({ root, includeHome: true, homeDir: home });
    expect(byName(withHome.items, 'homeskill')).toMatchObject({ scope: 'user', sourcePath: '~/.claude/skills/homeskill/SKILL.md' });
    expect(JSON.stringify(withHome.items.map((item) => item.candidate))).not.toContain('SECRET_AUTH');
  });

  it('marks an item that Codoptic already has under the same name', async () => {
    await put(path.join(root, '.codoptic/skills/deploy/SKILL.md'), '---\nname: deploy\ndescription: Mine\n---\nMine');
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    expect(byName(scan.items, 'deploy')?.exists).toBe(true);
  });
});

describe('importAgentSetup', () => {
  const idOf = async (name: string) => byName((await scanAgentSetup({ root, includeHome: false, homeDir: home })).items, name)?.id as string;

  it('copies only the ticked items, scrubs secret-looking text, and blanks MCP values', async () => {
    const selections = [{ id: await idOf('deploy') }, { id: await idOf('planner') }, { id: await idOf('fix') }, { id: await idOf('local-db') }];
    const result = await importAgentSetup({ root, includeHome: false, homeDir: home, selections });
    expect(result.outcomes.map((o) => o.status)).toEqual(['imported', 'imported', 'imported', 'imported']);
    expect(await readFile(path.join(root, '.codoptic/skills/deploy/SKILL.md'), 'utf8')).toContain(SECRET_REMOVED);
    expect(await readFile(path.join(root, '.codoptic/skills/deploy/SKILL.md'), 'utf8')).not.toContain('sk-ant-');
    expect(await readFile(path.join(root, '.codoptic/agents/planner.md'), 'utf8')).toContain('Plan it.');
    expect(await readFile(path.join(root, '.codoptic/commands/fix.md'), 'utf8')).toContain('Fix $ARGUMENTS');
    const mcpText = await readFile(path.join(root, 'mcp.json'), 'utf8');
    expect(mcpText).not.toContain('SECRET_VALUE');
    const parsed = parseMcpConfig(mcpText, 'project');
    expect(parsed.ok).toBe(true);
    const spec = parsed.ok ? parsed.servers.find((s) => s.name === 'local-db') : undefined;
    expect(spec).toMatchObject({ command: '/usr/local/bin/db-mcp', env: { DB_PASSWORD: '' } });
    expect(result.outcomes.find((o) => o.name === 'local-db')?.notes.join(' ')).toContain('Off until you approve');
  });

  it('leaves an imported MCP server unapproved, so it does not start by itself', async () => {
    await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: await idOf('local-db') }] });
    const parsed = parseMcpConfig(await readFile(path.join(root, 'mcp.json'), 'utf8'), 'project');
    if (!parsed.ok) throw new Error('mcp.json did not parse');
    const spec = parsed.servers[0];
    if (!spec) throw new Error('no server');
    expect(await isMcpServerApproved(root, spec.name, mcpServerFingerprint(spec))).toBe(false);
  });

  it('skips a clash unless replace is ticked, and keeps the old copy as a backup when it is replaced', async () => {
    await put(path.join(root, '.codoptic/agents/planner.md'), '---\ndescription: Mine\n---\nMY OWN BRIEF');
    const skipped = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: await idOf('planner') }] });
    expect(skipped.outcomes[0]).toMatchObject({ status: 'skipped' });
    expect(skipped.outcomes[0]?.reason).toContain('already has');
    expect(await readFile(path.join(root, '.codoptic/agents/planner.md'), 'utf8')).toContain('MY OWN BRIEF');

    const replaced = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: await idOf('planner'), replace: true }] });
    expect(replaced.outcomes[0]).toMatchObject({ status: 'replaced' });
    expect(await readFile(path.join(root, '.codoptic/agents/planner.md'), 'utf8')).toContain('Plan it.');
    const backup = replaced.outcomes[0]?.backup as string;
    expect(await readFile(backup, 'utf8')).toContain('MY OWN BRIEF');
  });

  it('does not overwrite an existing MCP server of the same name without replace', async () => {
    await put(path.join(root, 'mcp.json'), JSON.stringify({ mcpServers: { 'local-db': { command: '/usr/bin/mine' } } }));
    const result = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: await idOf('local-db') }] });
    expect(result.outcomes[0]?.status).toBe('skipped');
    expect(await readFile(path.join(root, 'mcp.json'), 'utf8')).toContain('/usr/bin/mine');
  });

  it('imports nothing for an item that has a problem, or for an id the scan did not find', async () => {
    const result = await importAgentSetup({
      root,
      includeHome: false,
      homeDir: home,
      selections: [{ id: await idOf('bad').catch(() => '') }, { id: 'a'.repeat(24) }],
    });
    expect(result.outcomes[1]).toMatchObject({ status: 'skipped' });
    expect(result.outcomes[1]?.reason).toContain('no longer found');
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    const badId = byName(scan.items, 'bad')?.id as string;
    const again = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: badId }] });
    expect(again.outcomes[0]?.status).toBe('skipped');
    await expect(readFile(path.join(root, '.codoptic/skills/bad/SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('refuses to edit an mcp.json that is not valid, and leaves it unchanged', async () => {
    await put(path.join(root, 'mcp.json'), '{ not json');
    const result = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: await idOf('local-db') }] });
    expect(result.outcomes[0]).toMatchObject({ status: 'skipped' });
    expect(await readFile(path.join(root, 'mcp.json'), 'utf8')).toBe('{ not json');
  });

  it('never copies the content of a symlinked file', async () => {
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    const linked = byName(scan.items, 'linked');
    const result = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: linked?.id as string }] });
    expect(result.outcomes[0]?.status).toBe('skipped');
    await expect(readFile(path.join(root, '.codoptic/commands/linked.md'), 'utf8')).rejects.toThrow();
  });

  it('writes home-folder items to the person\u2019s own Codoptic folder, not the repository', async () => {
    const scan = await scanAgentSetup({ root, includeHome: true, homeDir: home });
    const id = byName(scan.items, 'homeskill')?.id as string;
    const result = await importAgentSetup({ root, includeHome: true, homeDir: home, selections: [{ id }] });
    expect(result.outcomes[0]?.status).toBe('imported');
    expect(await readFile(path.join(home, '.codoptic/skills/homeskill/SKILL.md'), 'utf8')).toContain('Home body');
  });
});

describe('scrubSecrets and planMcpServer', () => {
  it('removes known credential shapes and counts them', () => {
    const out = scrubSecrets('a sk-ant-abcdefghijklmnop1234 b github_pat_11ABCDEFGHIJKLMNOPQRS c');
    expect(out.text).not.toContain('sk-ant-');
    expect(out.removed).toBe(2);
  });

  it('refuses a transport it cannot read and an http address that is not https', () => {
    expect(planMcpServer('ok-one', { type: 'sse', url: 'https://x.example.com' })).toMatchObject({ ok: false });
    expect(planMcpServer('ok-two', { url: 'http://x.example.com' })).toMatchObject({ ok: false, reason: expect.stringContaining('https') });
    expect(planMcpServer('ok-three', {})).toMatchObject({ ok: false });
  });
});

describe('Claude Code agents with a tools list', () => {
  it('maps the tools it has an equivalent for, and imports the agent with them', async () => {
    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    const reviewer = byName(scan.items, 'reviewer');
    expect(reviewer?.notes.join(' ')).toContain('Read to read_file');
    expect(reviewer?.notes.join(' ')).toContain('Imported read-only.');
    await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: reviewer?.id as string }] });
    const written = await readFile(path.join(root, '.codoptic/agents/reviewer.md'), 'utf8');
    expect(written).toContain('tools: read_file, search_text');
    expect(parseAgentFile(written).ok).toBe(true);
  });

  it('leaves out a tool with a limit or no equivalent, and never grants it', () => {
    const result = convertClaudeAgentFile('---\ndescription: Checks\ntools: Read, Bash(git:*), Task, mcp__x__y\n---\nCheck it.');
    expect(result.text).toContain('tools: read_file');
    expect(result.text).not.toContain('run_command');
    expect(result.notes.join(' ')).toContain('Left out, with no Codoptic equivalent: Bash(git:*), Task, mcp__x__y');
  });

  it('imports with no tools when none of its tools has an equivalent', () => {
    const result = convertClaudeAgentFile('---\ndescription: Plans\ntools: Task, NotebookEdit\n---\nPlan.');
    expect(result.text).toContain('tools: none');
    expect(parseAgentFile(result.text).ok).toBe(true);
    expect(result.notes.join(' ')).toContain('no tools');
  });

  it('reads a block list of tools and drops a Claude model alias', () => {
    const result = convertClaudeAgentFile('---\ndescription: Edits\nmodel: sonnet\ntools:\n  - Edit\n  - Write\n---\nEdit it.');
    expect(result.text).toContain('tools: edit_file, create_files');
    expect(result.text).not.toContain('model:');
    expect(result.notes.join(' ')).toContain('run\'s model');
    expect(result.notes.join(' ')).toContain('in its own worktree');
    expect(parseAgentFile(result.text).ok).toBe(true);
  });

  it('leaves a file with no tools list as it was', () => {
    const text = '---\ndescription: Plans work\n---\nPlan it.';
    expect(convertClaudeAgentFile(text)).toEqual({ text, notes: [] });
  });
});

describe('a skill\'s other text files', () => {
  it('copies the plain text files beside SKILL.md, refuses secrets, links and binaries, and makes nothing executable', async () => {
    const skill = path.join(root, '.claude/skills/ops');
    await put(path.join(skill, 'SKILL.md'), '---\nname: ops\ndescription: Run ops\n---\nRun scripts/check.py.');
    await put(path.join(skill, 'check.py'), 'print("ok") # sk-ant-abcdefghijklmnop1234\n');
    await put(path.join(skill, 'notes.md'), 'Reference notes.');
    await put(path.join(skill, '.env'), 'TOKEN=SECRET_ENV_VALUE');
    await put(path.join(skill, 'key.pem'), 'PRIVATE KEY');
    await mkdir(skill, { recursive: true });
    await writeFile(path.join(skill, 'blob.bin'), Buffer.from([0, 1, 2, 3]));
    await put(path.join(skill, 'scripts/run.sh'), 'echo hi');
    await writeFile(path.join(work, 'elsewhere.md'), 'OUTSIDE TEXT');
    await symlink(path.join(work, 'elsewhere.md'), path.join(skill, 'linked.md'));
    await chmod(path.join(skill, 'check.py'), 0o755);

    const scan = await scanAgentSetup({ root, includeHome: false, homeDir: home });
    const ops = byName(scan.items, 'ops');
    expect(ops?.problem).toBeUndefined();
    const notes = ops?.notes.join(' ') ?? '';
    expect(notes).toContain('Also copied: check.py, notes.md');
    expect(notes).toContain('.env (looks like a secret');
    expect(notes).toContain('key.pem (looks like a secret');
    expect(notes).toContain('blob.bin');
    expect(notes).toContain('linked.md (a symlink');
    expect(notes).toContain('1 subfolder is not copied');
    expect(JSON.stringify(scan.items.map((item) => item.candidate))).not.toContain('SECRET_ENV_VALUE');
    expect(JSON.stringify(scan.items.map((item) => item.candidate))).not.toContain('OUTSIDE TEXT');

    const result = await importAgentSetup({ root, includeHome: false, homeDir: home, selections: [{ id: ops?.id as string }] });
    expect(result.outcomes[0]?.status).toBe('imported');
    const dest = path.join(root, '.codoptic/skills/ops');
    expect(await readFile(path.join(dest, 'notes.md'), 'utf8')).toBe('Reference notes.');
    const copied = await readFile(path.join(dest, 'check.py'), 'utf8');
    expect(copied).not.toContain('sk-ant-abcdefghijklmnop1234');
    expect(copied).toContain(SECRET_REMOVED);
    expect((await stat(path.join(dest, 'check.py'))).mode & 0o111).toBe(0);
    await expect(readFile(path.join(dest, '.env'), 'utf8')).rejects.toThrow();
    await expect(readFile(path.join(dest, 'linked.md'), 'utf8')).rejects.toThrow();
  });
});

