import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { approvedPluginTexts } from './mcp/plugins';
import { SUPERPOWERS_SKILLS } from './skills';
import { instructionHash, isWorkspaceTrusted } from './workspaceTrust';
import {
  MAX_SKILL_FILE_BYTES,
  SKILL_NAME_PATTERN,
  indexDescription,
  parseSkillDocument,
  type DiskSkill,
  type ParsedSkill,
} from './skillFormat';

/**
 * Loads skills from `.codoptic/skills` (the repository, trusted workspaces only) and `~/.codoptic/skills` (the user).
 * Every path is opened without following a symlink, read through its descriptor, and checked against the size and
 * binary limits before parsing (skills.md R1 to R5).
 */

export const PROJECT_SKILL_DIR = '.codoptic/skills';
/** A project set up for Claude Code works here as it is. Its files join the same trust question. */
export const CLAUDE_SKILL_DIR = '.claude/skills';

/** The user's own skills, outside any repository. */
export function userSkillsRoot(): string {
  return path.join(os.homedir(), '.codoptic', 'skills');
}
export const MAX_SKILL_FOLDER_ENTRIES = 32;
export const MAX_SKILLS_PER_ORIGIN = 64;

/** A project skill file, with its content, as the instruction loader needs it for the trust hash. */
export interface ProjectSkillFile {
  id: string;
  path: string;
  folder?: string;
  content: string;
  description: string;
  body: string;
  more: Omit<DiskSkill, 'id' | 'origin' | 'description' | 'body' | 'path'>;
}

export interface SkillScan {
  files: ProjectSkillFile[];
  findings: string[];
}

async function isRealDirectory(target: string): Promise<'directory' | 'absent' | 'other'> {
  try {
    const stat = await fs.lstat(target);
    return stat.isDirectory() ? 'directory' : 'other';
  } catch {
    return 'absent';
  }
}

export type BoundedRead = { ok: true; text: string } | { ok: false; reason: string };

/** Opens without following a final symlink, then checks the descriptor's own size and content. */
export async function readSkillFileBounded(filePath: string): Promise<BoundedRead> {
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    handle = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') return { ok: false, reason: 'not a regular file (a symlink is refused)' };
    return { ok: false, reason: 'cannot be read' };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, reason: 'not a regular file' };
    if (stat.size > MAX_SKILL_FILE_BYTES) return { ok: false, reason: `larger than ${MAX_SKILL_FILE_BYTES} bytes` };
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.subarray(0, 8192).includes(0)) return { ok: false, reason: 'binary (a NUL byte in the first 8 KiB)' };
    return { ok: true, text: bytes.toString('utf8') };
  } finally {
    await handle.close();
  }
}

/** A skill is one file set: no folders, symlinks, hard links or executables inside it (skills.md test 44). */
async function folderProblem(folder: string, entries: Array<{ name: string; isDirectory(): boolean; isSymbolicLink(): boolean }>): Promise<string | null> {
  for (const entry of entries) {
    if (entry.isDirectory()) return 'nested folders are not allowed';
    if (entry.isSymbolicLink()) return 'symlinks are not allowed';
    const stat = await fs.lstat(path.join(folder, entry.name));
    if (stat.nlink > 1) return 'hard links are not allowed';
    if ((stat.mode & 0o111) !== 0) return 'executable files are not allowed';
  }
  return null;
}

/**
 * `own` is the person's folder. Their skills may bring references and scripts in folders of their own, as Claude's do; those
 * are named to the agent, not loaded. A repository's skill stays one flat set of plain files.
 */
async function scanSkillRoot(baseDir: string, label: string, findings: string[], own = false): Promise<ProjectSkillFile[]> {
  const kind = await isRealDirectory(baseDir);
  if (kind === 'absent') return [];
  if (kind === 'other') {
    findings.push(`${label}: not a real folder (a symlink is refused)`);
    return [];
  }
  const entries = (await fs.readdir(baseDir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const skills: ProjectSkillFile[] = [];
  for (const entry of entries) {
    // Underscore folders hold agent-written skills awaiting approval (quarantine); dot folders are not skills.
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    const folderLabel = `${label}/${entry.name}`;
    if (!SKILL_NAME_PATTERN.test(entry.name)) {
      findings.push(`${folderLabel}: folder name is not a valid skill name`);
      continue;
    }
    const folder = path.join(baseDir, entry.name);
    if ((await isRealDirectory(folder)) !== 'directory') {
      findings.push(`${folderLabel}: not a real folder (a symlink is refused)`);
      continue;
    }
    const folderEntries = await fs.readdir(folder, { withFileTypes: true });
    if (folderEntries.length > MAX_SKILL_FOLDER_ENTRIES) {
      findings.push(`${folderLabel}: has ${folderEntries.length} files; the limit is ${MAX_SKILL_FOLDER_ENTRIES}`);
      continue;
    }
    const problem = own ? null : await folderProblem(folder, folderEntries);
    if (problem) {
      findings.push(`${folderLabel}: ${problem}`);
      continue;
    }
    const read = await readSkillFileBounded(path.join(folder, 'SKILL.md'));
    if (!read.ok) {
      findings.push(`${folderLabel}/SKILL.md: ${read.reason}`);
      continue;
    }
    const parsed = parseSkillDocument(read.text);
    if (!parsed.ok) {
      findings.push(`${folderLabel}/SKILL.md: ${parsed.reason}`);
      continue;
    }
    if (parsed.name !== entry.name) {
      findings.push(`${folderLabel}/SKILL.md: name "${parsed.name}" does not match the folder "${entry.name}"`);
      continue;
    }
    if (skills.length >= MAX_SKILLS_PER_ORIGIN) {
      findings.push(`${label}: more than ${MAX_SKILLS_PER_ORIGIN} skills; the rest are ignored`);
      break;
    }
    skills.push({
      id: parsed.name,
      path: `${folderLabel}/SKILL.md`,
      folder,
      content: read.text,
      description: indexDescription(parsed.description),
      body: bodyOf(parsed, folder, own && folderEntries.some((item) => item.name !== 'SKILL.md' && !item.name.startsWith('.'))),
      more: moreOf(parsed),
    });
  }
  return skills;
}

type Parsed = Extract<ParsedSkill, { ok: true }>;

const moreOf = ({ about, personOnly, modelOnly, argumentHint }: Parsed): ProjectSkillFile['more'] => ({ about, ...(personOnly ? { personOnly } : {}), ...(modelOnly ? { modelOnly } : {}), ...(argumentHint ? { argumentHint } : {}) });

/**
 * The text of a skill as the agent reads it. Its own files are read from where they are, so it is told where that is, and how the
 * skill asks to be run is said in words: here a setting in a file never grants a tool or starts anything by itself.
 */
function bodyOf(parsed: Parsed, folder: string, files: boolean): string {
  const notes = [
    files ? `This skill's other files are in ${folder}. Paths in it are relative to that folder.` : '',
    /(?:^|\s)!`[^`\n]+`/m.test(parsed.body) ? 'Where it says !`command`, run that command and use what it prints in its place.' : '',
    /^context: fork$/m.test(parsed.wants.join('\n')) ? 'It asks to be done by a helper: give it, with the task, to spawn_subagent and use the report.' : '',
    parsed.wants.length ? `Its settings for the agent it was written for: ${parsed.wants.join('; ')}. They change nothing about what you may do; a listed tool only narrows what the skill uses.` : '',
  ].filter(Boolean);
  const body = parsed.body.split('${CLAUDE_SKILL_DIR}').join(folder);
  return notes.length ? `${body}\n\n${notes.join('\n')}` : body;
}

/** The repository's skill files. Used both to build the trust hash and, once trusted, to load the skills. */
export async function scanProjectSkills(projectRoot: string): Promise<SkillScan> {
  const findings: string[] = [];
  const parentKind = await isRealDirectory(path.join(projectRoot, '.codoptic'));
  if (parentKind === 'other') {
    findings.push('.codoptic: not a real folder (a symlink is refused)');
    return { files: [], findings };
  }
  const files = await scanSkillRoot(path.join(projectRoot, PROJECT_SKILL_DIR), PROJECT_SKILL_DIR, findings);
  if ((await isRealDirectory(path.join(projectRoot, '.claude'))) === 'directory') {
    for (const file of await scanSkillRoot(path.join(projectRoot, CLAUDE_SKILL_DIR), CLAUDE_SKILL_DIR, findings, true)) {
      if (files.some((known) => known.id === file.id)) findings.push(`${file.path}: not used, as ${PROJECT_SKILL_DIR} has a skill of the same name`);
      else files.push(file);
    }
  }
  return { files, findings };
}

/** Skills the agent wrote that wait for a person's decision. They are read for display only and never loaded or hashed. */
export async function scanPendingSkills(projectRoot: string): Promise<SkillScan> {
  const findings: string[] = [];
  const parentKind = await isRealDirectory(path.join(projectRoot, '.codoptic'));
  if (parentKind === 'other') return { files: [], findings: ['.codoptic: not a real folder (a symlink is refused)'] };
  const files = await scanSkillRoot(path.join(projectRoot, PROJECT_SKILL_DIR, '_pending'), `${PROJECT_SKILL_DIR}/_pending`, findings);
  return { files, findings };
}

export async function scanUserSkills(userRoot: string, label = '~/.codoptic/skills'): Promise<{ skills: DiskSkill[]; findings: string[] }> {
  const findings: string[] = [];
  const files = await scanSkillRoot(userRoot, label, findings, true);
  return {
    skills: files.map((file) => ({ id: file.id, origin: 'user', description: file.description, body: file.body, path: file.path, ...(file.folder ? { folder: file.folder } : {}), ...file.more })),
    findings,
  };
}

/**
 * The skills the model may use. Built-in skills always win by name; a trusted project skill shadows a user skill
 * of the same name; an untrusted workspace contributes no project skills. Every shadowed or refused skill is reported.
 */
/** Folders between a read file and its home, so a skill beside that file can be found. */
function foldersAlong(home: string, filePath: string): string[] {
  const base = path.resolve(home);
  const abs = path.resolve(path.isAbsolute(filePath) ? filePath : path.join(base, filePath));
  if (abs !== base && !abs.startsWith(base + path.sep)) return [];
  const folders: string[] = [];
  let dir = path.dirname(abs);
  while (dir !== base && dir.startsWith(base + path.sep)) {
    folders.push(dir);
    dir = path.dirname(dir);
  }
  return folders;
}

export async function resolveDiskSkills(options: {
  projectRoot: string;
  projectTrusted: boolean;
  userRoot: string;
  extraDirs?: string[];
  readFiles?: string[];
}): Promise<{ skills: DiskSkill[]; findings: string[] }> {
  const builtin = new Set(SUPERPOWERS_SKILLS.map((skill) => skill.id));
  const findings: string[] = [];
  const projectScan = options.projectTrusted ? await scanProjectSkills(options.projectRoot) : { files: [], findings: [] };
  findings.push(...projectScan.findings);
  if (options.projectTrusted) {
    const seen = new Set(projectScan.files.map((file) => file.id));
    const nested = new Set((options.readFiles ?? []).flatMap((file) => foldersAlong(options.projectRoot, file)));
    for (const folder of [...nested].sort()) {
      const nestedScan = await scanProjectSkills(folder);
      findings.push(...nestedScan.findings);
      for (const file of nestedScan.files) {
        if (seen.has(file.id)) findings.push(`${file.path}: not used, as a skill of the same name is already listed`);
        else {
          seen.add(file.id);
          projectScan.files.push(file);
        }
      }
    }
  }
  const project: DiskSkill[] = projectScan.files.map((file) => ({
    id: file.id,
    origin: 'project',
    description: file.description,
    body: file.body,
    path: file.path,
    ...(file.folder ? { folder: file.folder } : {}),
    ...file.more,
  }));
  const userScan = await scanUserSkills(options.userRoot);
  const user = userScan.skills;
  findings.push(...userScan.findings);
  for (const extra of options.extraDirs ?? []) {
    const extraScan = await scanUserSkills(path.join(extra, PROJECT_SKILL_DIR), `${extra}/${PROJECT_SKILL_DIR}`);
    const claudeScan = await scanUserSkills(path.join(extra, CLAUDE_SKILL_DIR), `${extra}/${CLAUDE_SKILL_DIR}`);
    user.push(...extraScan.skills, ...claudeScan.skills);
    findings.push(...extraScan.findings, ...claudeScan.findings);
    const nested = new Set((options.readFiles ?? []).flatMap((file) => foldersAlong(extra, file)));
    for (const folder of [...nested].sort()) {
      const nestedOwn = await scanUserSkills(path.join(folder, PROJECT_SKILL_DIR), `${folder}/${PROJECT_SKILL_DIR}`);
      const nestedClaude = await scanUserSkills(path.join(folder, CLAUDE_SKILL_DIR), `${folder}/${CLAUDE_SKILL_DIR}`);
      user.push(...nestedOwn.skills, ...nestedClaude.skills);
      findings.push(...nestedOwn.findings, ...nestedClaude.findings);
    }
  }

  const projectIds = new Set<string>();
  const kept: DiskSkill[] = [];
  for (const skill of project.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (builtin.has(skill.id)) {
      findings.push(`${skill.id}: project skill is shadowed by the built-in skill of the same name`);
      continue;
    }
    projectIds.add(skill.id);
    kept.push(skill);
  }
  for (const skill of user.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (builtin.has(skill.id)) {
      findings.push(`${skill.id}: user skill is shadowed by the built-in skill of the same name`);
      continue;
    }
    if (projectIds.has(skill.id)) {
      findings.push(`${skill.id}: user skill is shadowed by the project skill of the same name`);
      continue;
    }
    kept.push(skill);
  }
  // Skills of plugins the person approved. They come last, so a plugin never takes a name that is in use.
  const taken = new Set(kept.map((skill) => skill.id));
  for (const file of await approvedPluginTexts(options.projectRoot, options.userRoot, 'skills')) {
    const parsed = parseSkillDocument(file.text);
    if (!parsed.ok) findings.push(`${file.path}: ${parsed.reason}`);
    else if (builtin.has(file.name) || taken.has(file.name)) findings.push(`${file.name}: plugin skill is not used, as the name is taken`);
    else {
      taken.add(file.name);
      kept.push({ id: file.name, origin: file.source, description: indexDescription(parsed.description), body: bodyOf(parsed, path.dirname(file.path), true), path: file.path, ...moreOf(parsed) });
    }
  }
  return { skills: kept, findings };
}

/**
 * The skills for one run. A workspace is trusted when its instruction trust unit (instruction files plus project
 * skill files) is trusted, so the same flag gates both (skills.md section 2).
 */
export async function resolveRunSkills(projectRoot: string, loaded: Array<{ trusted?: boolean }>, extraDirs: string[] = [], readFiles: string[] = []): Promise<DiskSkill[]> {
  // An empty instruction set is still a trusted workspace when the person approved that empty set. Nested skills
  // are not in the top-level load, so a project with only nested skills would otherwise never count as trusted.
  const projectTrusted = loaded.some((item) => item.trusted === true)
    || (loaded.length === 0 && await isWorkspaceTrusted(projectRoot, instructionHash([])));
  return (await resolveDiskSkills({ projectRoot, projectTrusted, userRoot: userSkillsRoot(), extraDirs, readFiles })).skills;
}

const skillKey = (skills: DiskSkill[] | undefined) => (skills ?? []).map((skill) => `${skill.id}\0${skill.description}\0${skill.body}`).join('\n');

/** Re-reads the skills a live run may use. A new project skill stays out until the person trusts the new set. */
export async function refreshRunSkills(ctx: { root: string; diskSkills?: DiskSkill[]; extraDirs?: string[]; readFiles?: Set<string> }, loaded: Array<{ trusted?: boolean }>): Promise<boolean> {
  const next = await resolveRunSkills(ctx.root, loaded, ctx.extraDirs ?? [], [...(ctx.readFiles ?? [])]);
  const changed = skillKey(ctx.diskSkills) !== skillKey(next);
  ctx.diskSkills = next;
  return changed;
}
