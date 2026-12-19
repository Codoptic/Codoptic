import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { lspHome } from './servers';

const execFileAsync = promisify(execFile);

/**
 * Installs the pinned language servers into Codoptic's own folder, never into a project.
 *
 * What runs: `npm ci --ignore-scripts` against `servers/package-lock.json`, which pins every file by hash, with a
 * clean environment. `--ignore-scripts` means no package gets to run code at install time. Nothing comes from the
 * project being edited, and no project script runs. What was installed is written to `installed.json` and reported
 * to the person in the edit result that follows.
 */
export interface InstalledServer {
  name: string;
  version: string;
}
export interface InstallResult {
  ok: boolean;
  installed: InstalledServer[];
  message: string;
}

const SOURCE_DIR = path.join(process.cwd(), 'lib/code-space/runtime/lsp/servers');
const NPM_TIMEOUT_MS = 240_000;

let inFlight: Promise<InstallResult> | null = null;

export async function readInstalled(): Promise<InstalledServer[]> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(lspHome(), 'installed.json'), 'utf8')) as { servers?: InstalledServer[] };
    return Array.isArray(raw.servers) ? raw.servers : [];
  } catch {
    return [];
  }
}

async function installNow(sourceDir: string): Promise<InstallResult> {
  const target = path.join(lspHome(), 'npm');
  try {
    await fs.mkdir(target, { recursive: true });
    for (const file of ['package.json', 'package-lock.json']) await fs.copyFile(path.join(sourceDir, file), path.join(target, file));
    const extra: Record<string, string> = { npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
    const env = { ...getDefaultEnvironment(), ...extra } as NodeJS.ProcessEnv;
    await execFileAsync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--omit=dev'], {
      cwd: target,
      env,
      timeout: NPM_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    const lock = JSON.parse(await fs.readFile(path.join(target, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { version?: string }> };
    const manifest = JSON.parse(await fs.readFile(path.join(target, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    const installed = Object.keys(manifest.dependencies ?? {}).map((name) => ({ name, version: lock.packages?.[`node_modules/${name}`]?.version ?? 'unknown' }));
    await fs.writeFile(path.join(lspHome(), 'installed.json'), JSON.stringify({ installedAt: new Date().toISOString(), servers: installed }, null, 2));
    return { ok: true, installed, message: `Installed ${installed.map((item) => `${item.name} ${item.version}`).join(', ')} into ${lspHome()} (pinned by lockfile, no install scripts run).` };
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : 'unknown error';
    return { ok: false, installed: [], message: `Could not install the language servers (${reason}). Diagnostics stay off until they are on PATH or the install works.` };
  }
}

/** One install at a time; callers share it. `sourceDir` is only for tests. */
export function ensureLanguageServers(sourceDir = SOURCE_DIR): Promise<InstallResult> {
  inFlight ??= installNow(sourceDir).finally(() => {
    inFlight = null;
  });
  return inFlight;
}
