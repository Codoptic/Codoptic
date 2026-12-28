import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InstructionLoader } from '../instructionLoader';
import { instructionHash } from '../workspaceTrust';

let repo: string;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-import-repo-'));
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('instruction @ imports', () => {
  it('reads a file named with @ and puts its words into the instruction', async () => {
    await mkdir(path.join(repo, 'docs'), { recursive: true });
    await writeFile(path.join(repo, 'docs', 'style.md'), 'Use tabs.\n', 'utf8');
    await writeFile(path.join(repo, 'AGENTS.md'), '# Rules\n@docs/style.md\n', 'utf8');
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    const agents = items.find((item) => item.path === 'AGENTS.md');
    expect(agents?.content).toContain('Use tabs.');
    expect(items.some((item) => item.path === 'docs/style.md')).toBe(true);
  });

  it('changes the trust hash when an imported file changes', async () => {
    await writeFile(path.join(repo, 'style.md'), 'Use tabs.\n', 'utf8');
    await writeFile(path.join(repo, 'AGENTS.md'), '@style.md\n', 'utf8');
    const before = instructionHash(await new InstructionLoader().loadProjectInstructions(repo));
    await writeFile(path.join(repo, 'style.md'), 'Use spaces.\n', 'utf8');
    const after = instructionHash(await new InstructionLoader().loadProjectInstructions(repo));
    expect(after).not.toBe(before);
  });

  it('reads an import beside a nested instruction file', async () => {
    await mkdir(path.join(repo, 'pkg'), { recursive: true });
    await writeFile(path.join(repo, 'pkg', 'style.md'), 'Nested tabs.\n', 'utf8');
    await writeFile(path.join(repo, 'pkg', 'AGENTS.md'), '@style.md\n', 'utf8');
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    expect(items.find((item) => item.path === 'pkg/AGENTS.md')?.content).toContain('Nested tabs.');
    expect(items.some((item) => item.path === 'pkg/style.md')).toBe(true);
  });

  it('does not follow an import that leaves the project', async () => {
    await writeFile(path.join(repo, 'AGENTS.md'), '@../outside.md\nKeep this.\n', 'utf8');
    const items = await new InstructionLoader().loadProjectInstructions(repo);
    expect(items.find((item) => item.path === 'AGENTS.md')?.content).toContain('@../outside.md');
    expect(items.find((item) => item.path === 'AGENTS.md')?.content).toContain('Keep this.');
  });
});
