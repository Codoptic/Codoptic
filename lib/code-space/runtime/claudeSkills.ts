import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { approvePlugin, readPlugins } from './mcp/plugins';
import { parseSkillDocument, indexDescription, SKILL_NAME_PATTERN } from './skillFormat';
import { readSkillFileBounded, userSkillsRoot } from './skillLoader';

/**
 * Skills the person already has in Claude, offered to Codoptic: whole plugins (a pack of skills) and single skills. Adding one
 * copies it into the person's own Codoptic folders, so Claude's folders are only read and a later change there changes nothing here
 * until it is added again. A pack's name stands in front of its skills, as in Claude (`liam-skills:qa-tester`), and a single skill keeps
 * its own name.
 */

export interface ClaudeSkillOffer {
  id: string;
  kind: 'pack' | 'skill';
  name: string;
  description: string;
  skills: number;
  /** `same` is added and unchanged since; `older` was added from another version. */
  added: 'no' | 'same' | 'older';
}

interface Found extends Omit<ClaudeSkillOffer, 'added'> {
  dir: string;
  version: string;
}

/** What is copied of a pack. Its hooks and servers are left behind: this adds skills, not programs that start by themselves. */
const PACK_PARTS = ['.claude-plugin', 'skills', 'commands', 'agents'];
const MAX_FILES = 1_500;
const MAX_BYTES = 18 * 1024 * 1024;
/** Packs that go by another name here than their plugin does. */
const CALLED: Record<string, string> = { axion: 'axion-skills' };
/** Where a copy says which version it was made from. */
const STAMP = '.added-from.json';

const claudeHome = () => process.env.CODOPTIC_CLAUDE_HOME || path.join(os.homedir(), '.claude');
const desktopSkills = () => process.env.CODOPTIC_CLAUDE_DESKTOP_SKILLS || path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'local-agent-mode-sessions', 'skills-plugin');
const codopticHome = () => path.dirname(userSkillsRoot());
const folders = async (dir: string) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => path.join(dir, entry.name));

async function jsonFile(file: string): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function findPacks(): Promise<Found[]> {
  const installed = (await jsonFile(path.join(claudeHome(), 'plugins', 'installed_plugins.json'))).plugins;
  const packs: Found[] = [];
  for (const entries of Object.values(installed && typeof installed === 'object' ? installed : {})) {
    const entry = Array.isArray(entries) ? (entries[0] as { installPath?: unknown; version?: unknown } | undefined) : undefined;
    if (typeof entry?.installPath !== 'string') continue;
    const manifest = await jsonFile(path.join(entry.installPath, '.claude-plugin', 'plugin.json'));
    const plugin = typeof manifest.name === 'string' ? manifest.name : path.basename(path.dirname(entry.installPath));
    const name = CALLED[plugin] ?? plugin;
    const skills = (await folders(path.join(entry.installPath, 'skills'))).length;
    if (!SKILL_NAME_PATTERN.test(name) || !skills || packs.some((pack) => pack.name === name)) continue;
    packs.push({ id: `pack:${name}`, kind: 'pack', name, description: indexDescription(typeof manifest.description === 'string' ? manifest.description : ''), skills, dir: entry.installPath, version: String(entry.version ?? '') });
  }
  return packs;
}

async function findSkills(): Promise<Found[]> {
  const found = new Map<string, Found>();
  // The desktop app keeps a copy per account and session; the one changed last is the current one.
  const desktop = (await Promise.all((await folders(desktopSkills())).map(folders))).flat().map((dir) => path.join(dir, 'skills'));
  for (const base of [path.join(claudeHome(), 'skills'), ...desktop]) {
    const linked = (await fs.readdir(base, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isSymbolicLink()).map((entry) => path.join(base, entry.name));
    for (const dir of [...(await folders(base)), ...linked]) {
      const read = await readSkillFileBounded(path.join(dir, 'SKILL.md'));
      const parsed = read.ok ? parseSkillDocument(read.text) : null;
      if (!parsed?.ok || parsed.name !== path.basename(dir)) continue;
      const changed = (await fs.stat(path.join(dir, 'SKILL.md'))).mtimeMs;
      const version = String(Math.round(changed));
      const known = found.get(parsed.name);
      if (known && (known.dir.startsWith(claudeHome()) || Number(known.version) >= changed)) continue;
      found.set(parsed.name, { id: `skill:${parsed.name}`, kind: 'skill', name: parsed.name, description: indexDescription(parsed.description), skills: 1, dir, version });
    }
  }
  return [...found.values()];
}

const placeOf = (item: Found) => path.join(codopticHome(), item.kind === 'pack' ? 'plugins' : 'skills', item.name);

/** What Claude has on this computer, packs first, and whether Codoptic has it already. */
export async function listClaudeSkills(): Promise<ClaudeSkillOffer[]> {
  const found = [...(await findPacks()), ...(await findSkills())];
  const offers = await Promise.all(
    found.map(async ({ dir: _dir, version, ...offer }, index): Promise<ClaudeSkillOffer> => {
      const place = placeOf(found[index]!);
      if (!(await fs.stat(place).catch(() => null))) return { ...offer, added: 'no' };
      return { ...offer, added: (await jsonFile(path.join(place, STAMP))).version === version ? 'same' : 'older' };
    }),
  );
  // A pack added from a folder is not in Claude, and can still be taken away here.
  for (const dir of await folders(path.join(codopticHome(), 'plugins'))) {
    const name = path.basename(dir);
    if (offers.some((offer) => offer.id === `pack:${name}`) || !(await fs.stat(path.join(dir, STAMP)).catch(() => null))) continue;
    const manifest = await jsonFile(path.join(dir, '.claude-plugin', 'plugin.json'));
    offers.push({ id: `pack:${name}`, kind: 'pack', name, description: indexDescription(typeof manifest.description === 'string' ? manifest.description : ''), skills: (await folders(path.join(dir, 'skills'))).length, added: 'same' });
  }
  return offers.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'pack' ? -1 : 1));
}

/** Copies plain files only. A symlink or a hidden file is left out, and a folder over the limits is refused before anything is used. */
async function copyFolder(from: string, to: string, spent: Spent): Promise<void> {
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.endsWith('.backup') || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
    const source = path.join(from, entry.name);
    if (entry.isDirectory()) await copyFolder(source, path.join(to, entry.name), spent);
    // A link can point anywhere on this computer, so it is not followed; the person is told.
    else if (entry.isSymbolicLink()) spent.links.push(entry.name);
    else if (entry.isFile()) {
      spent.files += 1;
      spent.bytes += (await fs.stat(source)).size;
      if (spent.files > MAX_FILES || spent.bytes > MAX_BYTES) throw new Error(`It is larger than Codoptic takes (${MAX_FILES} files or ${MAX_BYTES / 1024 / 1024} MB).`);
      await fs.copyFile(source, path.join(to, entry.name));
    }
  }
}

/**
 * Adds or updates one of them. The new copy is made beside the old one and swapped in whole, so a failed copy leaves what was there.
 * A skill of the same name that did not come from here is the person's own and is never replaced.
 */
export async function addClaudeSkill(id: string): Promise<Added> {
  const item = [...(await findPacks()), ...(await findSkills())].find((candidate) => candidate.id === id);
  if (!item) return { ok: false, reason: 'Claude no longer has that skill on this computer.' };
  return install(item, (fresh, spent) => copyItem(item, fresh, spent));
}

type Added = { ok: true; name: string; note?: string } | { ok: false; reason: string };
interface Spent { files: number; bytes: number; links: string[] }

/**
 * Adds skills that lie loose in a folder, such as a project's `.claude/skills`, as one pack. With `prefix`, only those named with it are
 * taken and it is dropped from their names, so `bmad-help` becomes `bmad:help`.
 */
export async function addSkillFolder(options: { dir: string; name: string; description: string; version: string; prefix?: string; leave?: string[] }): Promise<Added> {
  const { dir, name, description, version, prefix = '', leave = [] } = options;
  if (!SKILL_NAME_PATTERN.test(name)) return { ok: false, reason: 'That is not a name for a pack.' };
  const taken = (await folders(dir)).filter((folder) => path.basename(folder).startsWith(prefix) && !leave.includes(path.basename(folder)));
  if (!taken.length) return { ok: false, reason: `No skills were found in ${dir}.` };
  return install({ id: `pack:${name}`, kind: 'pack', name, description, skills: taken.length, dir, version }, async (fresh, spent) => {
    for (const folder of taken) {
      const own = path.basename(folder).slice(prefix.length);
      if (!SKILL_NAME_PATTERN.test(own)) throw new Error(`${path.basename(folder)} cannot be named without ${prefix}.`);
      await copyFolder(folder, path.join(fresh, 'skills', own), spent);
    }
    await writeManifest(fresh, { name, description, version });
  });
}

async function writeManifest(fresh: string, manifest: Record<string, unknown>): Promise<void> {
  await fs.mkdir(path.join(fresh, '.claude-plugin'), { recursive: true });
  await fs.writeFile(path.join(fresh, '.claude-plugin', 'plugin.json'), JSON.stringify(manifest, null, 2));
}

async function copyItem(item: Found, fresh: string, spent: Spent): Promise<void> {
  if (item.kind === 'skill') return copyFolder(item.dir, fresh, spent);
  await fs.mkdir(fresh, { recursive: true });
  for (const part of PACK_PARTS) if (await fs.stat(path.join(item.dir, part)).catch(() => null)) await copyFolder(path.join(item.dir, part), path.join(fresh, part), spent);
  // Only its name and words: a manifest can also name servers to start.
  const manifest = await jsonFile(path.join(item.dir, '.claude-plugin', 'plugin.json'));
  await writeManifest(fresh, { name: item.name, description: manifest.description, version: manifest.version });
}

async function install(item: Found, copy: (fresh: string, spent: Spent) => Promise<void>): Promise<Added> {
  const place = placeOf(item);
  const there = await fs.lstat(place).catch(() => null);
  if (there && !(await fs.stat(path.join(place, STAMP)).catch(() => null))) return { ok: false, reason: `You have a ${item.kind === 'pack' ? 'plugin' : 'skill'} of your own named ${item.name}. It was left as it is.` };
  const spent: Spent = { files: 0, bytes: 0, links: [] };
  const mark = randomUUID();
  const fresh = `${path.dirname(place)}/.${item.name}.${mark}.new`;
  const old = `${path.dirname(place)}/.${item.name}.${mark}.old`;
  try {
    await copy(fresh, spent);
    await fs.writeFile(path.join(fresh, STAMP), JSON.stringify({ version: item.version }));
    if (there) await fs.rename(place, old);
    await fs.rename(fresh, place).catch(async (error) => {
      if (there) await fs.rename(old, place);
      throw error;
    });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'It could not be copied.' };
  } finally {
    await fs.rm(fresh, { recursive: true, force: true });
    await fs.rm(old, { recursive: true, force: true });
  }
  const note = spent.links.length ? { note: `${item.name} was added without ${spent.links.length === 1 ? 'a linked file' : `${spent.links.length} linked files`} (${spent.links.slice(0, 3).join(', ')}). A part of it may not work.` } : {};
  if (item.kind === 'skill') return { ok: true, name: item.name, ...note };
  // Choosing it is the approval, given for the files just copied and good in every project.
  const userFile = path.join(codopticHome(), 'mcp.json');
  const read = (await readPlugins(codopticHome(), userFile)).find((plugin) => plugin.report.name === item.name && plugin.report.source === 'user');
  const approved = read ? await approvePlugin(codopticHome(), item.name, read.report.digest, userFile) : null;
  return approved?.ok ? { ok: true, name: item.name, ...note } : { ok: false, reason: approved?.reason ?? 'It was copied but could not be read.' };
}

/** Takes away a copy made here. Claude keeps its own. */
export async function removeClaudeSkill(id: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const [kind, name = ''] = id.split(':');
  if ((kind !== 'pack' && kind !== 'skill') || !SKILL_NAME_PATTERN.test(name)) return { ok: false, reason: 'That is not a skill.' };
  const place = path.join(codopticHome(), kind === 'pack' ? 'plugins' : 'skills', name);
  if (!(await fs.stat(path.join(place, STAMP)).catch(() => null))) return { ok: false, reason: `${name} was not added from Claude, so it is left as it is.` };
  await fs.rm(place, { recursive: true, force: true });
  return { ok: true };
}
