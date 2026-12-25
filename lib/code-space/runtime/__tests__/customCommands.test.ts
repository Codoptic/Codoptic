// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expandSlashCommand, expandSlashCommands, listCommandsForRun, parseCommandFile, renderCommand, resolveCommands, scanProjectCommands, splitArguments } from '../customCommands';
import { goalCommand, withoutGoal } from '../goalStore';
import { InstructionLoader } from '../instructionLoader';
import { instructionHash } from '../workspaceTrust';

// Parity build, commands: `.codoptic/commands/<name>.md` is a prompt template the user runs as `/<name> args`.
// Project commands come from a repository, so they apply only in a trusted workspace and are part of its trust unit.

let root: string;
let userRoot: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-commands-'));
  userRoot = await mkdtemp(path.join(process.cwd(), '.tmp-commands-user-'));
  await mkdir(path.join(root, '.codoptic', 'commands'), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
});

const put = (name: string, text: string, dir = path.join(root, '.codoptic', 'commands')) => writeFile(path.join(dir, `${name}.md`), text);

describe('parseCommandFile', () => {
  it('reads a description and argument hint from frontmatter, and uses the first line when there is none', () => {
    const withFront = parseCommandFile('---\ndescription: Review a folder\nargument-hint: <folder>\n---\nReview $ARGUMENTS carefully.\n');
    expect(withFront).toEqual({ ok: true, description: 'Review a folder', argumentHint: '<folder>', body: 'Review $ARGUMENTS carefully.\n' });
    const plain = parseCommandFile('Summarise the last commit in two lines.\n\nBe brief.');
    expect(plain).toMatchObject({ ok: true, description: 'Summarise the last commit in two lines.' });
  });

  it('refuses an empty body, a binary file and a frontmatter that is not closed', () => {
    expect(parseCommandFile('---\ndescription: x\n---\n   \n')).toMatchObject({ ok: false });
    expect(parseCommandFile('---\ndescription: x\nbody')).toMatchObject({ ok: false, reason: expect.stringMatching(/not closed/) });
    expect(parseCommandFile('')).toMatchObject({ ok: false });
  });
});

describe('arguments', () => {
  it('splits on spaces, keeps quoted groups together and survives an unclosed quote', () => {
    expect(splitArguments('a "b c" d')).toEqual(['a', 'b c', 'd']);
    expect(splitArguments("x 'y z'")).toEqual(['x', 'y z']);
    expect(splitArguments('  ')).toEqual([]);
    expect(splitArguments('a "b c')).toEqual(['a', 'b c']);
  });

  it('fills $ARGUMENTS and $1 to $9, and appends the arguments when the template does not use them', () => {
    expect(renderCommand('Fix $1 in $2', 'bug src/app.ts')).toBe('Fix bug in src/app.ts');
    expect(renderCommand('Review: $ARGUMENTS', 'a b')).toBe('Review: a b');
    expect(renderCommand('No placeholders', 'extra stuff')).toBe('No placeholders\n\nARGUMENTS: extra stuff');
    expect(renderCommand('No placeholders', '')).toBe('No placeholders');
    expect(renderCommand('Use $3 here', 'one')).toBe('Use  here');
  });
});

describe('scanning and trust', () => {
  it('reads valid command files and reports bad ones without throwing', async () => {
    await put('review', '---\ndescription: Review\n---\nReview $ARGUMENTS');
    await put('Bad Name', 'x');
    await put('empty', '   ');
    await writeFile(path.join(root, '.codoptic', 'commands', 'notes.txt'), 'not a command');
    await writeFile(path.join(root, '.codoptic', 'commands', 'blob.md'), Buffer.from([0x68, 0, 0x69]));
    const scan = await scanProjectCommands(root);
    expect(scan.files.map((file) => file.name)).toEqual(['review']);
    expect(scan.findings.join('\n')).toMatch(/Bad Name/);
    expect(scan.findings.join('\n')).toMatch(/empty/);
    expect(scan.findings.join('\n')).toMatch(/blob/);
  });

  it('refuses a symlinked command file', async () => {
    await writeFile(path.join(root, 'outside.md'), 'secret prompt');
    await symlink(path.join(root, 'outside.md'), path.join(root, '.codoptic', 'commands', 'linked.md'));
    const scan = await scanProjectCommands(root);
    expect(scan.files).toEqual([]);
    expect(scan.findings.join('\n')).toMatch(/linked/);
  });

  it('applies project commands only in a trusted workspace, and a project command shadows a user command', async () => {
    await put('review', 'project review $ARGUMENTS');
    await put('only-user', 'user only', userRoot);
    await put('review', 'user review', userRoot);
    const untrusted = await resolveCommands({ projectRoot: root, projectTrusted: false, userRoot });
    expect(untrusted.commands.map((command) => `${command.name}:${command.origin}`).sort()).toEqual(['only-user:user', 'review:user']);
    const trusted = await resolveCommands({ projectRoot: root, projectTrusted: true, userRoot });
    expect(trusted.commands.map((command) => `${command.name}:${command.origin}`).sort()).toEqual(['only-user:user', 'review:project']);
    expect(trusted.findings.join('\n')).toMatch(/review: user command is shadowed by the project command/);
  });

  it('puts command files in the workspace trust unit, so changing one asks again', async () => {
    await writeFile(path.join(root, 'AGENTS.md'), 'rules');
    await put('review', 'v1');
    const first = instructionHash(await new InstructionLoader().loadProjectInstructions(root));
    await put('review', 'v2 with a new instruction');
    const second = instructionHash(await new InstructionLoader().loadProjectInstructions(root));
    expect(second).not.toBe(first);
    const paths = (await new InstructionLoader().loadProjectInstructions(root)).map((item) => item.path);
    expect(paths).toContain('.codoptic/commands/review.md');
  });
});

describe('expandSlashCommand', () => {
  it('turns "/name args" into the filled template, and leaves anything else alone', async () => {
    await put('fix', '---\ndescription: Fix\n---\nFix the bug in $1. Details: $ARGUMENTS');
    const options = { projectRoot: root, projectTrusted: true, userRoot };
    expect(await expandSlashCommand('/fix src/app.ts "null check"', options)).toEqual({ command: 'fix', origin: 'project', expanded: 'Fix the bug in src/app.ts. Details: src/app.ts "null check"' });
    expect(await expandSlashCommand('please /fix this', options)).toBeNull();
    expect(await expandSlashCommand('/unknown thing', options)).toBeNull();
    expect(await expandSlashCommand('/Fix', options)).toBeNull();
    expect(await expandSlashCommand('/fix', { ...options, projectTrusted: false })).toBeNull();
    expect(await expandSlashCommand('/fix\nmore on the next line', options)).toMatchObject({ command: 'fix' });
  });

  it('caps the expanded prompt', async () => {
    await put('big', 'x'.repeat(30_000));
    const out = await expandSlashCommand('/big', { projectRoot: root, projectTrusted: true, userRoot });
    expect(out?.expanded.length).toBeLessThanOrEqual(32_000);
  });

  it('lists the commands for the picker, with hints, without bodies', async () => {
    await put('fix', '---\ndescription: Fix a bug\nargument-hint: <file>\n---\nbody');
    const list = await listCommandsForRun({ projectRoot: root, projectTrusted: true, userRoot });
    expect(list).toEqual([{ name: 'fix', description: 'Fix a bug', argumentHint: '<file>', origin: 'project' }]);
  });
});

describe('skills as slash commands', () => {
  const skills = [
    { id: 'systematic-debugging', description: 'Find the cause before fixing it', origin: 'builtin' as const },
    { id: 'release-notes', description: 'Write release notes from the log', origin: 'project' as const },
    { id: 'Bad Name', description: 'not a command name', origin: 'user' as const },
  ];

  it('runs "/skill args" as an instruction to read that skill and follow it, with the arguments as the task', async () => {
    const options = { projectRoot: root, projectTrusted: true, userRoot, skills };
    const out = await expandSlashCommand('/systematic-debugging the login test fails sometimes', options);
    expect(out).toMatchObject({ command: 'systematic-debugging', origin: 'skill' });
    expect(out?.expanded).toMatch(/read_skill/);
    expect(out?.expanded).toContain('"systematic-debugging"');
    expect(out?.expanded).toContain('the login test fails sometimes');
    const bare = await expandSlashCommand('/release-notes', options);
    expect(bare?.expanded).toMatch(/read_skill/);
    expect(bare?.expanded).not.toMatch(/Task:/);
  });

  it('lets a command of the same name win, and leaves an unknown name or a name that is not a command name alone', async () => {
    await put('release-notes', '---\ndescription: Mine\n---\nWrite them my way: $ARGUMENTS');
    const options = { projectRoot: root, projectTrusted: true, userRoot, skills };
    expect(await expandSlashCommand('/release-notes v2', options)).toMatchObject({ origin: 'project', expanded: 'Write them my way: v2' });
    expect(await expandSlashCommand('/nothing-here', options)).toBeNull();
    expect(await expandSlashCommand('/Bad Name', options)).toBeNull();
  });

  it('lists skills after the commands in the picker, once each, with the skill origin and no body', async () => {
    await put('release-notes', '---\ndescription: Mine\n---\nbody');
    const list = await listCommandsForRun({ projectRoot: root, projectTrusted: true, userRoot, skills });
    expect(list.map((item) => [item.name, item.origin])).toEqual([['release-notes', 'project'], ['systematic-debugging', 'skill']]);
    expect(JSON.stringify(list)).not.toMatch(/read_skill/);
  });
});


describe('several commands in one message', () => {
  const skills = ['qa-tester', 'deep-research'].map((id) => ({ id, description: id, origin: 'user' as const }));
  const expand = (text: string) => expandSlashCommands(text, { projectRoot: root, projectTrusted: true, userRoot, skills });

  it('uses every skill stacked at the start, once each, with the task they share', async () => {
    const result = await expand('/qa-tester /deep-research /qa-tester compare the two parsers');
    expect(result).toMatchObject({ command: 'qa-tester, deep-research', origin: 'skill' });
    expect(result!.expanded).toContain('all of these skills for this request: "qa-tester", "deep-research"');
    expect(result!.expanded).toContain('Task: compare the two parsers');
  });

  it('mixes a saved prompt with a skill', async () => {
    await put('ship', 'Release $ARGUMENTS now.');
    const result = await expand('/ship /qa-tester version 2');
    expect(result!.expanded).toContain('Release version 2 now.');
    expect(result!.expanded).toContain('"qa-tester"');
  });

  it('only offers a skill named inside a sentence, and keeps the sentence', async () => {
    const result = await expand('Explain what /qa-tester does, then look at /etc/hosts and /unknown.');
    expect(result!.expanded).toContain('Task: Explain what /qa-tester does');
    expect(result!.expanded).toMatch(/If its wording asks for it/);
    expect(result!.command).toBe('qa-tester');
  });

  it('leaves a message without a known name as typed, and one command as before', async () => {
    expect(await expand('open /etc/hosts and /nothing here')).toBeNull();
    expect(await expand('/qa-tester the parser')).toEqual(await expandSlashCommand('/qa-tester the parser', { projectRoot: root, projectTrusted: true, userRoot, skills }));
  });

  it('works with /goal on either side', () => {
    expect(goalCommand('/qa-tester /goal every test passes')).toBe('every test passes');
    expect(goalCommand('/goal /qa-tester every test passes')).toBe('every test passes');
    expect(withoutGoal('/qa-tester /goal every test passes')).toBe('/qa-tester every test passes');
    expect(withoutGoal('/goal /qa-tester every test passes')).toBe('/qa-tester every test passes');
    expect(goalCommand('Explain what /goal does')).toBeNull();
    expect(withoutGoal('Explain what /goal does')).toBe('Explain what /goal does');
  });
});
