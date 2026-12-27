import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
