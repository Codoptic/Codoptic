// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Runs a plain Node process (not vitest) that asks the engine where its state goes, with a fake home folder. */
async function askRoot(env: Record<string, string>) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'guard-home-'));
  const script = path.join(home, 'ask.ts');
  const sidecar = path.join(process.cwd(), 'lib/documents/sidecar.ts');
  await writeFile(script, `import { sidecarPath } from ${JSON.stringify(sidecar)};\nconsole.log(sidecarPath('/invented/file.docx', 'model'));\n`);
  const base: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TMPDIR: os.tmpdir() };
  try {
    const out = await run(path.join(process.cwd(), 'node_modules/.bin/tsx'), [script], { env: { ...base, ...env } as NodeJS.ProcessEnv, cwd: process.cwd() });
    return { ok: true as const, stdout: out.stdout.trim(), home };
  } catch (error) {
    return { ok: false as const, stderr: String((error as { stderr?: string }).stderr ?? error), home };
  }
}

describe('where a document engine process keeps its state', () => {
  it('refuses the home folder in a plain script that sets no state folder, and names the variable', async () => {
    const result = await askRoot({});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stderr).toMatch(/CODOPTIC_STATE_DIR/);
    if (!result.ok) expect(await readdir(result.home)).not.toContain('.codoptic');
  });

  it('uses the app default folder inside the Next.js server (NEXT_RUNTIME set by the build)', async () => {
    const result = await askRoot({ NEXT_RUNTIME: 'nodejs' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.stdout).toContain(path.join('.codoptic', 'documents'));
  });

  it('uses CODOPTIC_STATE_DIR when a script sets it', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'guard-state-'));
    const result = await askRoot({ CODOPTIC_STATE_DIR: dir });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.stdout.startsWith(path.join(dir, 'documents'))).toBe(true);
  });
});
