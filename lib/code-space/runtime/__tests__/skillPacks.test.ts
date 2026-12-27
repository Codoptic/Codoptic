import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAgentFile, resolveAgents } from '../customAgents';
import { convertClaudeAgentFile } from '../claudeAgentFile';
import { renderCommand, resolveCommands } from '../customCommands';
import { InstructionLoader } from '../instructionLoader';
import { parseSkillDocument } from '../skillFormat';
import { resolveDiskSkills } from '../skillLoader';
import { findSkills, formatSkillCatalog, readSkillBody, skillHint, type DiskSkill } from '../skills';
import { leavesProcessBehind, withoutTrailingAmpersand } from '../tools/terminalTools';

const skill = (id: string, about: string, more: Partial<DiskSkill> = {}): DiskSkill => ({ id, origin: 'user', description: about.slice(0, 160), about, body: `Body of ${id}`, path: id, ...more });
const PACK = [
  skill('liam-skills:api-audit', 'Audits REST and GraphQL API designs for breaking changes and OWASP risks.'),
  skill('liam-skills:pdf-design', 'Designs PDF reports with page layouts, tables and brand fonts.'),
  skill('bmad:create-prd', 'Creates a product requirements document with the user step by step.'),
  skill('vercel:runtime-cache', 'Caches data between functions in a region with tags.'),
  ...Array.from({ length: 60 }, (_, index) => skill(`liam-skills:other-${index}`, `Handles topic${index} matters in detail.`)),
];
const entries = (skills: DiskSkill[]) => skills.map((item) => ({ ...item, title: item.id }));

describe('skill packs are found when needed, not listed', () => {
  it('counts a large pack once, and lists single skills and small packs skill by skill', () => {
    const text = formatSkillCatalog(entries([...PACK, skill('deep-research', 'Researches a topic.')]));
    expect(text).toContain('- deep-research: Researches a topic.');
    expect(text).toMatch(/liam-skills \(62\)/);
    expect(text).toContain('- bmad:create-prd:');
    expect(text).not.toContain('OWASP');
    expect(text.length).toBeLessThan(500);
  });

  it('leaves out what only the person may call for, but reads it when they do', () => {
    const own = skill('deploy', 'Deploys to production.', { personOnly: true });
    expect(formatSkillCatalog(entries([own]))).not.toContain('deploy');
    expect(findSkills('deploy to production', [own])).toMatch(/^No skill/);
    expect(readSkillBody('deploy', [own])).toContain('Body of deploy');
  });

  it('finds by what is asked, and by either way of writing a name', () => {
    expect(findSkills('audit my GraphQL API', PACK).split('\n')[1]).toContain('liam-skills:api-audit');
    for (const name of ['bmad:create-prd', 'bmad-create-prd', '/bmad:create-prd']) expect(readSkillBody(name, PACK), name).toContain('Body of bmad:create-prd');
    expect(readSkillBody('create-prd', PACK)).toBeNull();
  });

  it('offers a fitting skill with a request, and nothing when none clearly fits', () => {
    expect(skillHint('Audit this REST API for breaking changes', PACK)).toContain('liam-skills:api-audit');
    expect(skillHint('Fix the failing test in cart.js', PACK)).toBe('');
    // One shared word is a coincidence unless it is the skill's whole name.
    const more = [...PACK, skill('bmad:prd', 'Validates requirements.'), skill('bmad:party-mode', 'Several agents talk.')];
    expect(skillHint('Write a PRD for a booking app', more)).toContain('bmad:prd');
    expect(skillHint('Add a dark mode switch', more)).toBe('');
    expect(skillHint('hello', PACK)).toBe('');
    expect(skillHint('Use the "x" skill. Call read_skill with id "x"', PACK)).toBe('');
  });
});

describe('what real skill files contain', () => {
  const read = (front: string) => parseSkillDocument(`---\n${front}\n---\nBody`);
  it.each([
    ['a folded description after a blank line', 'name: a\ndescription: >\n\n  Does things.'],
    ['a key with an underscore or a digit', 'name: a\ndescription: d\nwhen_to_use: later\nv2-note: y'],
    ['a comment after a value', 'name: a # the name\ndescription: d'],
    ['lists and blocks under other keys', 'name: a\ndescription: d\npaths: ["*.ts"]\nhooks:\n  Stop:\n    - x'],
  ])('reads %s', (_what, front) => expect(read(front)).toMatchObject({ ok: true, name: 'a' }));

  it('reads a closing fence with spaces after it', () => expect(parseSkillDocument('---\nname: a\ndescription: d\n---  \nBody')).toMatchObject({ ok: true, body: 'Body' }));
  it('reads who may call it and its hint', () => expect(read('name: a\ndescription: d\ndisable-model-invocation: true\nuser-invocable: false\nargument-hint: "[file]"')).toMatchObject({ personOnly: true, modelOnly: true, argumentHint: '[file]' }));
});

it('counts words of a command as Claude does when the file uses $0 or $ARGUMENTS[n]', () => {
  expect(renderCommand('$1-$2', 'a b')).toBe('a-b');
  expect(renderCommand('$0-$1', 'a b')).toBe('a-b');
  expect(renderCommand('$ARGUMENTS[0]|$ARGUMENTS[1]|$ARGUMENTS', 'a "b c"')).toBe('a|b c|a "b c"');
  expect(renderCommand('costs $100', 'x')).toContain('costs $100');
});

describe('a project set up for Claude Code', () => {
  let root = '';
  beforeEach(async () => void (root = await mkdtemp(path.join(os.tmpdir(), 'claude-project-'))));
  afterEach(() => rm(root, { recursive: true, force: true }));
  const put = async (file: string, text: string) => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  };

  it('gives its skills, commands and agents once trusted, and asks for trust because of them', async () => {
    await put('.claude/skills/notes/SKILL.md', '---\nname: notes\ndescription: Notes\ncontext: fork\n---\nSee ${CLAUDE_SKILL_DIR}/more/a.md and !`git log -1`');
    await put('.claude/skills/notes/more/a.md', 'x');
    await put('.claude/commands/make.md', 'Make $1');
    await put('.codoptic/commands/make.md', 'Own make $1');
    await put('.claude/agents/keeper.md', '---\nname: keeper\ndescription: >\n  Keeps\n  rules\ntools: Read, Bash(git:*)\nmodel: haiku\n---\nKeep.');
    const none = path.join(root, 'none');
    const options = { projectRoot: root, projectTrusted: true, userRoot: none };
    const { skills } = await resolveDiskSkills(options);
    expect(skills.map((item) => item.id)).toEqual(['notes']);
    expect(skills[0]!.body).toContain(path.join(root, '.claude/skills/notes/more/a.md'));
    expect(skills[0]!.body).toMatch(/run that command[\s\S]*done by a helper/);
    expect((await resolveCommands(options)).commands.map((item) => item.body)).toEqual(['Own make $1']);
    expect((await resolveAgents(options)).agents).toMatchObject([{ name: 'keeper', description: 'Keeps rules', tools: ['read_file'] }]);
    expect((await resolveDiskSkills({ ...options, projectTrusted: false })).skills).toEqual([]);
    const loaded = await new InstructionLoader().loadProjectInstructions(root);
    expect(loaded.map((item) => item.path)).toEqual(expect.arrayContaining(['.claude/skills/notes/SKILL.md', '.claude/agents/keeper.md']));
    expect(loaded.every((item) => item.trusted !== true)).toBe(true);
  });

  it('keeps the tools an agent may not use', () => {
    const read = parseAgentFile(convertClaudeAgentFile('---\nname: a\ndescription: d\ndisallowedTools: Write, Edit\n---\nx').text);
    expect(read).toMatchObject({ ok: true, disallowedTools: ['create_files', 'edit_file'] });
  });
});

describe('a process left behind', () => {
  it.each(['(node server.js &)', 'node server.js & echo $! > pid; echo "kill later"', 'node server.js > log & echo $!', 'node server.js &', 'serve & echo "pid $!"'])('sees %s', (line) => expect(leavesProcessBehind(line)).toBe(true));
  it.each(['npm run build # done &', "cat > notes.md <<'EOF'\nR&\nEOF", 'node s.js & sleep 1; curl x; kill $!', 'a & b & wait', 'echo "R&D &"', 'npm test 2>&1 && echo ok', 'node s.js & P=$!; sleep 1; kill $P'])('lets %s run', (line) => expect(leavesProcessBehind(line)).toBe(false));
  it.each([['serve &', 'serve'], ['serve > log 2>&1 & echo $!', 'serve > log 2>&1'], ['serve & echo "pid $!"', 'serve'], ['a && b', 'a && b'], ['a & echo hi', 'a & echo hi']])('takes the & off a background command: %s', (line, bare) => expect(withoutTrailingAmpersand(line)).toBe(bare));
});
