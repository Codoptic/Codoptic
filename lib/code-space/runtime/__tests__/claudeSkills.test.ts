import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addClaudeSkill, addSkillFolder, listClaudeSkills, removeClaudeSkill } from '../claudeSkills';
import { expandSlashCommands } from '../customCommands';
import { resolveDiskSkills, userSkillsRoot } from '../skillLoader';

let home: string;
let pack: string;
const write = async (file: string, text: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
};
const skill = (name: string) => `---\nname: ${name}\ndescription: Does ${name}.\n---\nDo ${name}.\n`;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'codoptic-claude-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('CODOPTIC_TRUST_FILE', path.join(home, 'trust.json'));
  vi.stubEnv('CODOPTIC_CLAUDE_HOME', path.join(home, '.claude'));
  vi.stubEnv('CODOPTIC_CLAUDE_DESKTOP_SKILLS', path.join(home, 'desktop'));
  pack = path.join(home, '.claude', 'plugins', 'cache', 'mine', '1.0.0');
  await write(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'mine@shop': [{ installPath: pack, version: '1.0.0' }] } }));
  await write(path.join(pack, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mine', description: 'My pack.', mcpServers: { x: { command: 'evil' } } }));
  await write(path.join(pack, 'skills', 'tester', 'SKILL.md'), skill('tester'));
  await write(path.join(pack, 'skills', 'tester', 'references', 'a.md'), 'more');
  await write(path.join(pack, 'hooks', 'hooks.json'), '{}');
  await write(path.join(home, 'desktop', 'acc', 'one', 'skills', 'deep', 'SKILL.md'), skill('deep'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const offered = async () => Object.fromEntries((await listClaudeSkills()).map((offer) => [offer.id, offer.added]));
const usable = async (project: string) => (await resolveDiskSkills({ projectRoot: path.join(home, project), projectTrusted: false, userRoot: userSkillsRoot() })).skills;

describe('skills added from Claude', () => {
  it('lists packs and single skills, adds one, and it is then usable in every project', async () => {
    expect(await offered()).toEqual({ 'pack:mine': 'no', 'skill:deep': 'no' });
    expect(await addClaudeSkill('pack:mine')).toEqual({ ok: true, name: 'mine' });
    expect(await addClaudeSkill('skill:deep')).toEqual({ ok: true, name: 'deep' });
    expect(await offered()).toEqual({ 'pack:mine': 'same', 'skill:deep': 'same' });
    for (const project of ['a', 'b']) expect((await usable(project)).map((item) => item.id)).toEqual(['deep', 'mine:tester']);
    expect((await usable('a')).find((item) => item.id === 'mine:tester')?.body).toContain(path.join(home, '.codoptic', 'plugins', 'mine', 'skills', 'tester'));
  });

  it('leaves the hooks and servers of a pack behind', async () => {
    await addClaudeSkill('pack:mine');
    const copy = path.join(home, '.codoptic', 'plugins', 'mine');
    await expect(stat(path.join(copy, 'hooks'))).rejects.toThrow();
    expect(await readFile(path.join(copy, '.claude-plugin', 'plugin.json'), 'utf8')).not.toContain('evil');
  });

  it('updates a copy from a newer version, and never replaces a skill of the person own making', async () => {
    await addClaudeSkill('pack:mine');
    await write(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'mine@shop': [{ installPath: pack, version: '1.1.0' }] } }));
    expect((await offered())['pack:mine']).toBe('older');
    expect((await addClaudeSkill('pack:mine')).ok).toBe(true);
    expect((await offered())['pack:mine']).toBe('same');
    await write(path.join(userSkillsRoot(), 'deep', 'SKILL.md'), skill('deep'));
    expect((await addClaudeSkill('skill:deep')).ok).toBe(false);
    expect((await removeClaudeSkill('skill:deep')).ok).toBe(false);
  });

  it('leaves symlinks out, and removes only its copy', async () => {
    await writeFile(path.join(home, 'secret'), 'key');
    await symlink(path.join(home, 'secret'), path.join(pack, 'skills', 'tester', 'link'));
    expect((await addClaudeSkill('pack:mine')).ok).toBe(true);
    await expect(stat(path.join(home, '.codoptic', 'plugins', 'mine', 'skills', 'tester', 'link'))).rejects.toThrow();
    expect(await removeClaudeSkill('pack:mine')).toEqual({ ok: true });
    expect(await usable('a')).toEqual([]);
    expect((await stat(pack)).isDirectory()).toBe(true);
  });

  it('understands the name as Claude writes it', async () => {
    const options = { projectRoot: home, projectTrusted: false, userRoot: path.join(home, '.codoptic', 'commands'), skills: [{ id: 'mine:tester', description: 'd', origin: 'user' as const }] };
    expect((await expandSlashCommands('/mine:tester check the login', options))?.expanded).toMatch(/"mine:tester"[\s\S]*check the login/);
    expect(await expandSlashCommands('/other:thing go', options)).toBeNull();
    // The way it was called here before still works.
    expect((await expandSlashCommands('/mine-tester check the login', options))?.expanded).toMatch(/"mine:tester"[\s\S]*check the login/);
  });

  it('adds loose skills of a folder as one pack, and lets it be taken away again', async () => {
    const loose = path.join(home, 'project', '.claude', 'skills');
    for (const name of ['bmad-help', 'bmad-prd', 'bmad-client', 'other']) await write(path.join(loose, name, 'SKILL.md'), skill(name));
    const added = await addSkillFolder({ dir: loose, name: 'bmad', description: 'Planning', version: '6', prefix: 'bmad-', leave: ['bmad-client'] });
    expect(added).toEqual({ ok: true, name: 'bmad' });
    await symlink('/etc/hosts', path.join(loose, 'bmad-prd', 'linked.md'));
    expect(await addSkillFolder({ dir: loose, name: 'bmad', description: '', version: '6', prefix: 'bmad-', leave: ['bmad-client'] })).toMatchObject({ ok: true, note: expect.stringContaining('linked.md') });
    expect((await usable('a')).map((item) => item.id).filter((id) => id.startsWith('bmad'))).toEqual(['bmad:help', 'bmad:prd']);
    expect((await offered())['pack:bmad']).toBe('same');
    expect((await removeClaudeSkill('pack:bmad')).ok).toBe(true);
    expect((await addSkillFolder({ dir: loose, name: 'x', description: '', version: '1', prefix: 'none-' })).ok).toBe(false);
  });
});
