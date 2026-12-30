/**
 * add_package and install_software. Packages come only from the official registries (PyPI, npm) and Homebrew, by exact name.
 * Nothing runs while a package installs: pip takes wheels only (--only-binary :all:, so no setup code runs), and npm runs no
 * install scripts (--ignore-scripts). Versions are pinned in packages/pins.txt. Nothing runs with sudo, and nothing is piped into a shell.
 *
 * The command runner is passed in, so tests use a fake and nothing is installed for real.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { interpreterFor } from '../script/run';

export type Exec = (command: string, args: string[], options: { cwd: string; env: Record<string, string>; timeoutMs: number; signal?: AbortSignal }) => Promise<{ code: number; stdout: string; stderr: string }>;

export const PYPI_INDEX = 'https://pypi.org/simple';
export const NPM_REGISTRY = 'https://registry.npmjs.org/';
const MAX_NAMES = 20;

/**
 * Where packages are kept: Codoptic's own state folder, never Tic's folder. Tic and its scripts can write in Tic's folder, and an
 * install runs the private Python outside the sandbox, so a file planted beside it there would run with the person's own rights.
 */
export const packagesFolder = (): string => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'tic-packages');

const INSTALL_MS = 10 * 60_000;
const BREW_MS = 30 * 60_000;
const SAFE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin';
const BREW_CANDIDATES = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew'];
const NPM_CANDIDATES = ['/opt/homebrew/bin/npm', '/usr/local/bin/npm', '/usr/bin/npm'];

/** A Python package name, with an optional exact version: "pandas", "pandas==2.2.2". */
const PYTHON_SPEC = /^([A-Za-z0-9][A-Za-z0-9._-]{0,80})(?:==([A-Za-z0-9.+!_-]{1,40}))?$/u;
/** An npm package name, scoped or not, with an optional exact version: "lodash", "@scope/tool@1.2.3". No URLs, no git or file specs. */
const NPM_SPEC = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?))?$/u;
/** A Homebrew formula or cask name: letters, digits and . _ + @ -, no tap, no path. */
const BREW_NAME = /^[a-z0-9][a-z0-9+._@-]{0,79}$/u;

const running = new Set<string>();

/** The names a person or the model listed: a list, or one string split on commas and spaces. */
export function splitNames(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/u) : [];
  return [...new Set(raw.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))];
}

export interface ParsedSpecs {
  specs: string[];
  /** The bare names, without versions: what the person names. */
  bare: string[];
}

/** Checks every name against its registry's rules. A name that does not fit refuses the whole request. */
export function parseSpecs(language: 'python' | 'javascript', raw: string[]): ParsedSpecs | { error: string } {
  if (raw.length === 0) return { error: 'Name the packages to install.' };
  if (raw.length > MAX_NAMES) return { error: `At most ${MAX_NAMES} packages at a time.` };
  const specs: string[] = [];
  const bare: string[] = [];
  for (const item of raw) {
    const match = (language === 'python' ? PYTHON_SPEC : NPM_SPEC).exec(item);
    if (!match) return { error: `“${item}” is not a package name from the registry, so nothing was installed.` };
    specs.push(item);
    bare.push(match[1]!);
  }
  return { specs, bare };
}

/** The web address a package comes from, for the person to see. */
export const registryOf = (language: 'python' | 'javascript'): string => (language === 'python' ? 'pypi.org' : 'registry.npmjs.org');

async function firstExisting(candidates: string[]): Promise<string | undefined> {
  return candidates.find((file) => existsSync(file));
}

async function pinsFile(folder: string): Promise<string> {
  return path.join(folder, 'pins.txt');
}

/** Rewrites one language's section of the pins file, keeping the other's. */
async function writePins(folder: string, language: 'python' | 'javascript', lines: string[]): Promise<void> {
  const file = await pinsFile(folder);
  const prefix = language === 'python' ? 'python ' : 'npm ';
  const kept = (await readFile(file, 'utf8').catch(() => '')).split('\n').filter((line) => line && !line.startsWith(prefix));
  await writeFile(file, [...kept, ...lines.map((line) => `${prefix}${line}`)].join('\n') + '\n', { mode: 0o600 });
}

/** A minimal environment for an install: no keys, no proxy, and a home folder of its own. */
function envFor(folder: string): Record<string, string> {
  return { PATH: SAFE_PATH, HOME: folder, TMPDIR: folder, LANG: 'en_AU.UTF-8', PIP_CONFIG_FILE: '/dev/null', NPM_CONFIG_USERCONFIG: path.join(folder, 'npmrc') };
}

/** Installs Python or npm packages into private folders under `folder` (packagesFolder), and pins their versions. */
export async function addPackages(input: { language: 'python' | 'javascript'; specs: ParsedSpecs; folder: string; exec: Exec; signal?: AbortSignal; python?: string; npm?: string }): Promise<{ ok: true; pins: string[] } | { ok: false; why: string }> {
  const key = `${input.folder}:${input.language}`;
  if (running.has(key)) return { ok: false, why: 'Packages for that language are already being installed. Try again when that finishes.' };
  running.add(key);
  try {
    const packages = input.folder;
    await mkdir(packages, { recursive: true, mode: 0o700 });
    const env = envFor(input.folder);
    const options = { cwd: packages, env, timeoutMs: INSTALL_MS, signal: input.signal };
    if (input.language === 'python') {
      const base = input.python ?? interpreterFor('python', existsSync)?.command;
      if (!base) return { ok: false, why: 'This Mac has no Python 3 to install packages with.' };
      const venv = path.join(packages, 'python', 'venv');
      const venvPython = path.join(venv, 'bin', 'python');
      if (!existsSync(venvPython)) {
        const made = await input.exec(base, ['-m', 'venv', venv], options);
        if (made.code !== 0) return { ok: false, why: `Tic could not make a private Python folder. ${made.stderr.trim().split('\n').slice(-2).join(' ')}` };
      }
      const install = await input.exec(venvPython, ['-m', 'pip', 'install', '--isolated', '--disable-pip-version-check', '--no-input', '--only-binary', ':all:', '--index-url', PYPI_INDEX, ...input.specs.specs], options);
      if (install.code !== 0) return { ok: false, why: `The install did not finish. ${install.stderr.trim().split('\n').slice(-3).join(' ')}` };
      const freeze = await input.exec(venvPython, ['-m', 'pip', 'freeze', '--disable-pip-version-check'], options);
      const pins = freeze.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
      await writePins(input.folder, 'python', pins);
      return { ok: true, pins };
    }
    const npm = input.npm ?? (await firstExisting(NPM_CANDIDATES));
    if (!npm) return { ok: false, why: 'This Mac has no npm to install packages with.' };
    const prefix = path.join(packages, 'npm');
    await mkdir(prefix, { recursive: true, mode: 0o700 });
    await writeFile(path.join(packages, 'npmrc'), '', { mode: 0o600 });
    const install = await input.exec(npm, ['install', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', '--registry', NPM_REGISTRY, ...input.specs.specs], options);
    if (install.code !== 0) return { ok: false, why: `The install did not finish. ${install.stderr.trim().split('\n').slice(-3).join(' ')}` };
    const manifest = JSON.parse(await readFile(path.join(prefix, 'package.json'), 'utf8').catch(() => '{}')) as { dependencies?: Record<string, string> };
    const pins = Object.entries(manifest.dependencies ?? {}).map(([name, version]) => `${name}@${version}`);
    await writePins(input.folder, 'javascript', pins);
    return { ok: true, pins };
  } catch (error) {
    return { ok: false, why: error instanceof Error ? error.message : 'The packages could not be installed.' };
  } finally {
    running.delete(key);
  }
}

/** Installs one Homebrew formula or cask by its exact name, with no sudo and no script piped into a shell. */
export async function installSoftware(input: { name: string; cask: boolean; exec: Exec; brew?: string; signal?: AbortSignal }): Promise<{ ok: true; command: string } | { ok: false; why: string }> {
  if (!BREW_NAME.test(input.name)) return { ok: false, why: `“${input.name}” is not a Homebrew name, so nothing was installed.` };
  const brew = input.brew ?? (await firstExisting(BREW_CANDIDATES));
  if (!brew) return { ok: false, why: 'Homebrew is not installed on this Mac, so nothing was installed.' };
  const args = ['install', ...(input.cask ? ['--cask'] : []), input.name];
  const env = { PATH: SAFE_PATH, HOME: process.env.HOME ?? '', HOMEBREW_NO_ANALYTICS: '1', HOMEBREW_NO_AUTO_UPDATE: '1', NONINTERACTIVE: '1' };
  const done = await input.exec(brew, args, { cwd: process.env.HOME ?? '/', env, timeoutMs: BREW_MS, signal: input.signal });
  const command = `brew ${args.join(' ')}`;
  if (done.code !== 0) return { ok: false, why: `${command} did not finish. ${done.stderr.trim().split('\n').slice(-3).join(' ')}` };
  return { ok: true, command };
}

