import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InstructionLoader } from '../instructionLoader';
import { refreshRunSkills, resolveRunSkills } from '../skillLoader';
import { grantWorkspaceTrust, instructionHash } from '../workspaceTrust';

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-refresh-skills-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-refresh-skills-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function writeSkill(name: string, body: string) {
  const folder = path.join(repo, '.codoptic', 'skills', name);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: A test skill.\n---\n${body}\n`, 'utf8');
}

describe('refreshRunSkills', () => {
  it('picks up a skill the person trusted during the run, and leaves an untrusted one out', async () => {
    await writeSkill('deploy', 'Run it.');
    await grantWorkspaceTrust(repo, instructionHash(await new InstructionLoader().loadProjectInstructions(repo)));
    const ctx = { root: repo, diskSkills: await resolveRunSkills(repo, await new InstructionLoader().loadProjectInstructions(repo)) };
    expect(ctx.diskSkills.map((skill) => skill.id)).toContain('deploy');

    await writeSkill('notes', 'Keep notes.');
    expect(await refreshRunSkills(ctx, await new InstructionLoader().loadProjectInstructions(repo))).toBe(true);
    expect(ctx.diskSkills.map((skill) => skill.id)).not.toContain('notes');

    await grantWorkspaceTrust(repo, instructionHash(await new InstructionLoader().loadProjectInstructions(repo)));
    expect(await refreshRunSkills(ctx, await new InstructionLoader().loadProjectInstructions(repo))).toBe(true);
    expect(ctx.diskSkills.map((skill) => skill.id)).toEqual(expect.arrayContaining(['deploy', 'notes']));
  });

  it('loads a skill from a folder this conversation was given', async () => {
    const extra = await mkdtemp(path.join(process.cwd(), '.tmp-refresh-skills-extra-'));
    const folder = path.join(extra, '.claude', 'skills', 'notes');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), '---\nname: notes\ndescription: Notes from the extra folder.\n---\nKeep notes.\n', 'utf8');
    const skills = await resolveRunSkills(repo, [], [extra]);
    expect(skills.map((skill) => skill.id)).toContain('notes');
    await rm(extra, { recursive: true, force: true });
  });

  it('loads a nested project skill after a file beside it has been read', async () => {
    const folder = path.join(repo, 'pkg', '.claude', 'skills', 'notes');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), '---\nname: notes\ndescription: Notes beside this package.\n---\nKeep notes.\n', 'utf8');
    await mkdir(path.join(repo, 'pkg'), { recursive: true });
    await writeFile(path.join(repo, 'pkg', 'index.ts'), 'export {}\n', 'utf8');
    await grantWorkspaceTrust(repo, instructionHash(await new InstructionLoader().loadProjectInstructions(repo)));
    const loaded = await new InstructionLoader().loadProjectInstructions(repo);
    expect((await resolveRunSkills(repo, loaded)).map((skill) => skill.id)).not.toContain('notes');
    const ctx = { root: repo, diskSkills: await resolveRunSkills(repo, loaded), readFiles: new Set(['pkg/index.ts']) };
    expect(await refreshRunSkills(ctx, loaded)).toBe(true);
    expect(ctx.diskSkills.map((skill) => skill.id)).toContain('notes');
  });
});
