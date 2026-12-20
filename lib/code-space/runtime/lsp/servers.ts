import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The language servers Codoptic knows how to run. A server is found on the user's PATH first (their own install wins),
 * then in Codoptic's own folder, where `install.ts` puts the pinned npm servers. A project's `node_modules/.bin` is
 * never used: running a binary a repository ships is a decision for the shell tool and its approvals, not for a
 * background helper.
 */
export interface LspServerSpec {
  id: string;
  label: string;
  /** Lower-case extensions with the dot. */
  extensions: string[];
  languageIds: Record<string, string>;
  /** The program to look for on PATH and the arguments to start it with. */
  command: string;
  args: string[];
  /** Set for servers Codoptic can install itself from `servers/package-lock.json`. */
  npmBin?: { package: string; script: string };
  /** Extensions whose diagnostics come from somewhere else already (the in-process TypeScript check). */
  noDiagnosticsFor?: string[];
  /** Sent in `initialize`. Used to stop a server running the project's own code (see rust below). */
  initializationOptions?: Record<string, unknown>;
  /**
   * Added to the server's environment. Used to stop a server running the project's own code outside the shell tool's approvals
   * and sandbox: a Go toolchain named in go.mod, cgo, a cargo rustc wrapper (QA LSP-1).
   */
  env?: Record<string, string>;
}

export const LSP_SERVERS: LspServerSpec[] = [
  {
    id: 'typescript',
    label: 'TypeScript and JavaScript',
    extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
    languageIds: { '.ts': 'typescript', '.tsx': 'typescriptreact', '.mts': 'typescript', '.cts': 'typescript', '.js': 'javascript', '.jsx': 'javascriptreact', '.mjs': 'javascript', '.cjs': 'javascript' },
    command: 'typescript-language-server',
    args: ['--stdio'],
    npmBin: { package: 'typescript-language-server', script: 'lib/cli.mjs' },
    noDiagnosticsFor: ['.ts', '.tsx', '.mts', '.cts'],
  },
  {
    id: 'python',
    label: 'Python',
    extensions: ['.py', '.pyi'],
    languageIds: { '.py': 'python', '.pyi': 'python' },
    command: 'pyright-langserver',
    args: ['--stdio'],
    npmBin: { package: 'pyright', script: 'langserver.index.js' },
  },
  {
    id: 'go',
    label: 'Go',
    extensions: ['.go'],
    languageIds: { '.go': 'go' },
    command: 'gopls',
    args: [],
    // `go list` can download the toolchain a go.mod names and run it, and cgo runs a C compiler on the project's files. Neither
    // happens here, and no module is downloaded or go.mod rewritten.
    env: { GOTOOLCHAIN: 'local', GOFLAGS: '-mod=readonly', CGO_ENABLED: '0', GOPROXY: 'off' },
  },
  {
    id: 'rust',
    label: 'Rust',
    extensions: ['.rs'],
    languageIds: { '.rs': 'rust' },
    command: 'rust-analyzer',
    args: [],
    // rust-analyzer runs build scripts and procedural macros by default, which is the project's own code running
    // outside the shell tool's approvals and sandbox. Both are switched off, and so is the cargo check on save.
    initializationOptions: { cargo: { buildScripts: { enable: false } }, procMacro: { enable: false }, checkOnSave: false },
    // `cargo metadata` runs the rustc named by a project's .cargo/config.toml wrapper settings. These override them, and no
    // crate is fetched.
    env: { RUSTC_WRAPPER: '', RUSTC_WORKSPACE_WRAPPER: '', CARGO_NET_OFFLINE: 'true' },
  },
];

let registry: LspServerSpec[] = LSP_SERVERS;

/** Test hook: replace the known servers. Pass nothing to restore the real list. */
export function setLspServersForTests(specs?: LspServerSpec[]): void {
  registry = specs ?? LSP_SERVERS;
}

export function specForFile(file: string): LspServerSpec | null {
  const extension = path.extname(file).toLowerCase();
  return registry.find((spec) => spec.extensions.includes(extension)) ?? null;
}

export function languageIdFor(spec: LspServerSpec, file: string): string {
  return spec.languageIds[path.extname(file).toLowerCase()] ?? 'plaintext';
}

export function diagnosticsWanted(spec: LspServerSpec, file: string): boolean {
  return !spec.noDiagnosticsFor?.includes(path.extname(file).toLowerCase());
}

/** Where Codoptic keeps the servers it installs. `CODOPTIC_LSP_DIR` moves it (tests do). */
export function lspHome(): string {
  return process.env.CODOPTIC_LSP_DIR || path.join(os.homedir(), '.codoptic', 'lsp');
}

export function lspEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.CODE_SPACE_LSP ?? '').toLowerCase();
  if (value === 'off' || value === '0' || value === 'false') return false;
  if (value === 'on' || value === '1' || value === 'true') return true;
  return !env.VITEST;
}

export function lspInstallEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const value = (env.CODE_SPACE_LSP_INSTALL ?? '').toLowerCase();
  return !(value === 'off' || value === '0' || value === 'false');
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    await fs.access(file, fs.constants.X_OK);
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

export async function findOnPath(command: string, envPath = process.env.PATH ?? ''): Promise<string | null> {
  if (path.isAbsolute(command)) return (await isExecutable(command)) ? command : null;
  const names = process.platform === 'win32' ? [`${command}.exe`, `${command}.cmd`, command] : [command];
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

export interface ResolvedLaunch {
  command: string;
  args: string[];
  source: 'path' | 'installed';
  initializationOptions?: Record<string, unknown>;
  env?: Record<string, string>;
}

/**
 * The TypeScript a TypeScript server must run: Codoptic's own, from its install folder or its app folder. The server
 * prefers the TypeScript in the project's node_modules when none is named, and that TypeScript loads the plugins a
 * tsconfig lists, which is project code running with no approval (QA2-1).
 */
async function codopticTsserver(): Promise<string | null> {
  const appRoot = process.env.CODOPTIC_APP_ROOT || process.cwd();
  for (const base of [path.join(lspHome(), 'npm'), appRoot]) {
    const file = path.join(base, 'node_modules', 'typescript', 'lib', 'tsserver.js');
    try {
      await fs.access(file);
      return file;
    } catch {
      /* try the next place */
    }
  }
  return null;
}

/** How to start this server now, or null when it is neither on PATH nor installed by Codoptic. */
export async function resolveLaunch(spec: LspServerSpec): Promise<ResolvedLaunch | null> {
  // Version 6 of typescript-language-server takes the TypeScript to use as an initialization option, not a flag.
  const typescript = spec.id === 'typescript' ? await codopticTsserver() : null;
  if (spec.id === 'typescript' && !typescript) return null;
  const options = spec.initializationOptions ?? (typescript ? { tsserver: { path: typescript } } : undefined);
  const onPath = await findOnPath(spec.command);
  if (onPath) return { command: onPath, args: spec.args, source: 'path', initializationOptions: options, env: spec.env };
  if (spec.npmBin) {
    const script = path.join(lspHome(), 'npm', 'node_modules', spec.npmBin.package, spec.npmBin.script);
    try {
      await fs.access(script);
      return { command: process.execPath, args: [script, ...spec.args], source: 'installed', initializationOptions: options, env: spec.env };
    } catch {
      return null;
    }
  }
  return null;
}
