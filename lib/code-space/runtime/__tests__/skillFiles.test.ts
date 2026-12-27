import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { referencesTokenLocation } from '@/lib/security/tokenReference';
import { readSkill } from '../tools/planTools';
import { readSkillFile, skillFolderFor } from '../skillFiles';
import type { DiskSkill } from '../skillFormat';

// Audit F7: a loaded skill's reference file is readable by the model, read only, inside that skill's folder.
let scratch: string;
let folder: string;
let skill: DiskSkill;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'skill-files-'));
  folder = path.join(scratch, 'skills', 'release');
  await mkdir(path.join(folder, 'references'), { recursive: true });
  await writeFile(path.join(folder, 'SKILL.md'), '---\nname: release\ndescription: Check a release.\n---\nBody.');
  await writeFile(path.join(folder, 'references', 'checklist.md'), '1. tests pass\n');
  await writeFile(path.join(folder, '.env'), 'TOKEN=secret');
  await writeFile(path.join(scratch, 'skills', 'outside.md'), 'not yours');
  await symlink(path.join(scratch, 'skills', 'outside.md'), path.join(folder, 'references', 'link.md'));
  skill = { id: 'release', origin: 'user', description: 'Check a release.', body: 'Body.', path: 'release/SKILL.md', folder };
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('reading a loaded skill file (audit F7)', () => {
  it('finds the skill folder for a path inside it, and none for a path outside', () => {
    expect(skillFolderFor(path.join(folder, 'references', 'checklist.md'), [skill])).toBe(folder);
    expect(skillFolderFor(path.join(scratch, 'skills', 'outside.md'), [skill])).toBeNull();
    expect(skillFolderFor('references/checklist.md', [skill])).toBeNull();
  });

  it('reads a reference file as its text', async () => {
    const read = await readSkillFile(folder, path.join(folder, 'references', 'checklist.md'));
    expect(read).toEqual({ ok: true, text: '1. tests pass\n' });
  });

  it('refuses a secret file, a link, and a path that is not a file in the folder', async () => {
    expect(await readSkillFile(folder, path.join(folder, '.env'))).toMatchObject({ ok: false });
    expect(await readSkillFile(folder, path.join(folder, 'references', 'link.md'))).toMatchObject({ ok: false, reason: expect.stringContaining('link') });
    expect(await readSkillFile(folder, path.join(folder, 'references'))).toMatchObject({ ok: false });
    expect(await readSkillFile(folder, path.join(folder, '..', 'outside.md'))).toMatchObject({ ok: false });
  });
});

// A clean-up skill told the agent where its references were; the shell was refused there, since that folder also holds trust records.
describe('a working copy of an installed skill', () => {
  it('names a folder the shell may use, with the scripts and references, and leaves out links and secrets', async () => {
    const installed = path.join(scratch, 'home', 'me', '.codoptic', 'skills', 'release');
    await mkdir(path.join(installed, 'scripts'), { recursive: true });
    await writeFile(path.join(installed, 'SKILL.md'), 'Body.');
    await writeFile(path.join(installed, 'scripts', 'check.sh'), 'echo ok', { mode: 0o755 });
    await writeFile(path.join(installed, '.env'), 'TOKEN=secret');
    await symlink('/etc/hosts', path.join(installed, 'scripts', 'link'));
    const own: DiskSkill = { ...skill, folder: installed, body: `Run ${installed}/scripts/check.sh first.` };
    const read = async () => /Run (\S+)\/scripts\/check\.sh/.exec((await readSkill({} as never, { id: 'c', name: 'read_skill', input: { id: 'release' } } as never, { diskSkills: [own] } as never)).content)![1]!;
    const copy = await read();
    expect(referencesTokenLocation(installed)).toBe(true);
    expect(referencesTokenLocation(copy)).toBe(false);
    expect((await stat(path.join(copy, 'scripts', 'check.sh'))).mode & 0o100).toBe(0o100);
    for (const left of ['.env', 'scripts/link']) await expect(stat(path.join(copy, left))).rejects.toThrow();
    expect(skillFolderFor(path.join(copy, 'SKILL.md'), [own])).toBe(copy);
    expect(await read()).toBe(copy);

    // What is done to the copy never reaches the original, and a changed skill is copied afresh.
    await writeFile(path.join(copy, 'SKILL.md'), 'changed');
    expect(await readFile(path.join(installed, 'SKILL.md'), 'utf8')).toBe('Body.');
    await writeFile(path.join(installed, 'SKILL.md'), 'A longer body.');
    const second = await read();
    expect(second).not.toBe(copy);
    await rm(path.dirname(copy), { recursive: true, force: true });
    await rm(path.dirname(second), { recursive: true, force: true });
  });

  it('keeps the folder of a skill the shell can already reach', async () => {
    const own: DiskSkill = { ...skill, body: `See ${folder}/references.` };
    expect((await readSkill({} as never, { id: 'c', name: 'read_skill', input: { id: 'release' } } as never, { diskSkills: [own] } as never)).content).toContain(`${folder}/references`);
  });
});
