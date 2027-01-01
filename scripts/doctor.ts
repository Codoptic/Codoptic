/**
 * Codoptic health check from the terminal.
 *
 *   npm run doctor                   # prints each check, what was found, and the fix
 *   npm run doctor -- --json         # the same report as JSON
 *   npm run doctor -- --no-models    # the same checks, with no request to a model provider
 *
 * Exits 1 when any check failed, so it can gate a script. Warnings exit 0. The same command as `codoptic doctor`
 * (lib/health/doctorCli.ts). Makes real one-token requests to each model provider that has a key set, unless --no-models.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectEnv, runDoctor } from '@/lib/health/doctorCli';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');

async function main(): Promise<number> {
  // Command-line scripts do not load .env files as Next does. Real environment values still win.
  await loadProjectEnv(process.env);
  return runDoctor(process.argv.slice(2), {
    env: process.env,
    cwd: process.cwd(),
    checkoutRoot: REPO_ROOT,
    fetch,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
  });
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The health checks could not run.');
    process.exitCode = 1;
  },
);
