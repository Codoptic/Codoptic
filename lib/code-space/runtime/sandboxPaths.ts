import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Paths shared by the macOS profile and the Linux sandbox, so the two cannot drift apart.

/**
 * Folders tools write to as a matter of course. Only those that exist are listed. Only cache and registry folders: a
 * folder whose files a later, unsandboxed run would execute (a bin or shim folder, a toolchain) is not here, because a
 * binary written there from inside the sandbox would persist and run outside it (QA F1).
 */
export const TOOL_CACHES = [
  '.npm/_cacache', '.npm/_logs', '.yarn/berry', '.yarn/cache', '.pnpm-store', 'Library/pnpm/store', '.bun/install/cache', '.deno/deps', '.deno/gen',
  '.cargo/registry', '.cargo/git', '.gradle', '.m2/repository', '.nuget/packages', '.node-gyp', '.cache', 'go/pkg', 'Library/Caches', 'Library/Logs',
  '.config/configstore', '.local/state',
];

/** The caches a tool stops without, and what shows that a command uses the tool: its name in the command, or its file in the project. */
const NEEDED_CACHES: Array<{ word: RegExp; files: string[]; folders: string[] }> = [
  { word: /\bgo\b/, files: ['go.mod'], folders: ['go/pkg', ...(process.platform === 'linux' ? ['.cache'] : [])] },
  { word: /\bcargo\b/, files: ['Cargo.toml'], folders: ['.cargo/registry', '.cargo/git'] },
  { word: /\bmvnw?\b/, files: ['pom.xml'], folders: ['.m2/repository'] },
  { word: /\bgradlew?\b/, files: ['build.gradle', 'build.gradle.kts'], folders: ['.gradle'] },
  { word: /\bdotnet\b/, files: [], folders: ['.nuget/packages'] },
  { word: /\bpnpm\b/, files: ['pnpm-lock.yaml'], folders: process.platform === 'darwin' ? ['Library/pnpm/store'] : [] },
  { word: /\byarn\b/, files: ['yarn.lock'], folders: ['.yarn/berry'] },
  { word: /\bbun\b/, files: ['bun.lock', 'bun.lockb'], folders: ['.bun/install/cache'] },
];

/**
 * Makes the caches a command needs when they are not there yet: on a new computer, or after a clean-up. The sandbox opens only folders
 * that exist, so without this `npm install` always failed there, and npm blamed "root-owned files" (2 January 2027). They are made here
 * and not opened by path: a command that may make `~/.npm` itself could put a link or a folder of its own programs in its place.
 */
export function makeNeededCaches(home: string, root: string, line: string): void {
  const needed = NEEDED_CACHES.filter((tool) => tool.word.test(line) || tool.files.some((file) => existsSync(path.join(root, file)))).flatMap((tool) => tool.folders);
  for (const folder of ['.npm/_cacache', '.npm/_logs', ...needed]) {
    try {
      mkdirSync(path.join(home, folder), { recursive: true });
    } catch {
      // A home that cannot be written: the command then fails as it would have.
    }
  }
}

/**
 * Folders that hold programs and shims. Denied after the allowances (the last matching rule wins), so nothing above can
 * reopen them, and denied whether or not they exist yet.
 */
export const TOOL_BIN_DENY = [
  // Files a later, unsandboxed run executes without being asked: Gradle runs every init script at the start of a build, and
  // pre-commit runs the hook repositories it caches (QA2-04). Their parent folders stay writable for the caches next to them.
  '.gradle/init.d', '.gradle/init.gradle', '.gradle/init.gradle.kts', '.gradle/gradle.properties', '.cache/pre-commit',
  // A browser a later run would start outside the sandbox (QA3-09).
  '.cache/puppeteer',
  '.cargo/bin', '.rustup/toolchains', '.local/bin', '.deno/bin', '.bun/bin', 'go/bin', '.yarn/bin', 'Library/pnpm/bin', '.npm-global', '.pyenv/shims', '.rbenv/shims', '.nodenv/shims', '.asdf/shims', '.volta/bin',
];

export function quoted(value: string): string {
  // The value sits inside a profile string; a quote or backslash must not end it.
  return value.replace(/[\\"]/g, (char) => `\\${char}`);
}

export function real(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** Every spelling of a path the profile must know: Seatbelt matches the resolved path, not a symlink to it. */
export function spellings(dir: string): string[] {
  return [...new Set([dir, real(dir)])];
}


/** The folders the sandbox lets a command write: the project, temporary folders, `/dev` and the tool caches that exist. */
export function writableFolders(root: string, home: string, tmp: string[], exists: (file: string) => boolean): string[] {
  const writable = new Set<string>();
  for (const dir of [root, ...tmp, '/dev', ...(linkedGit(root)?.writable ?? [])]) for (const item of spellings(dir)) writable.add(item);
  for (const cache of TOOL_CACHES) {
    const full = path.join(home, cache);
    if (exists(full)) for (const item of spellings(full)) writable.add(item);
  }
  return [...writable];
}

/** What git needs of the main repository when the run works in one of its worktrees, and what must stay closed there. */
export interface LinkedGit {
  writable: string[];
  closed: string[];
  /** The worktree's own config, when the repository reads one (`extensions.worktreeConfig`) and it isn't there yet. */
  missingConfig?: string;
}

/**
 * In a worktree `.git` is a file that names a folder in the main repository, and `git add` and `git commit` write there. Those places
 * are opened: this worktree's own folder, and the objects, branches and logs. Hooks and config stay closed, in the main repository and
 * in the worktree's folder, and so does the `.git` file: pointed elsewhere, later git calls would read a config a command wrote.
 * The `.git` file is not believed by itself (a command could have written it): the main repository has to name this worktree back.
 */
export function linkedGit(root: string): LinkedGit | null {
  try {
    const pointer = path.join(realpathSync(root), '.git');
    if (!lstatSync(pointer).isFile()) return null;
    const named = /^gitdir: (.+)$/m.exec(readFileSync(pointer, 'utf8'))?.[1]?.trim();
    if (!named) return null;
    const own = realpathSync(path.resolve(path.dirname(pointer), named));
    const common = path.dirname(path.dirname(own));
    if (path.basename(path.dirname(own)) !== 'worktrees') return null;
    if (realpathSync(path.resolve(own, readFileSync(path.join(own, 'commondir'), 'utf8').trim())) !== common) return null;
    if (realpathSync(path.resolve(own, readFileSync(path.join(own, 'gitdir'), 'utf8').trim())) !== pointer) return null;
    const ownConfig = path.join(own, 'config.worktree');
    const readsOwn = /^\s*worktreeconfig\s*=\s*(true|yes|on|1)\b/im.test(readFileSync(path.join(common, 'config'), 'utf8'));
    return {
      ...(readsOwn && !existsSync(ownConfig) ? { missingConfig: ownConfig } : {}),
      writable: [own, path.join(common, 'objects'), path.join(common, 'refs'), path.join(common, 'logs')],
      closed: [pointer, ...['config.worktree', 'commondir', 'gitdir', 'hooks'].map((name) => path.join(own, name)), path.join(common, 'hooks'), path.join(common, 'config')],
    };
  } catch {
    return null;
  }
}
