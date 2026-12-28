import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOOK_EVENTS, listedHooks, loadUserHooks, parseHooksFile, runCwdChangedHooks, runFileChangedHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

let repo: string;
let stateDir: string;
let saved: string | undefined;

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-cwd-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-cwd-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  await mkdir(path.join(repo, '.agent'), { recursive: true });
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function trusted(hooks: unknown) {
  await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify({ hooks }), 'utf8');
  const first = await loadUserHooks(repo);
  await grantHookTrust(repo, first.pinned!.digest);
  return loadUserHooks(repo);
}

describe('FileChanged and CwdChanged', () => {
  it('are known events that run', () => {
    expect(HOOK_EVENTS).toEqual(expect.arrayContaining(['FileChanged', 'CwdChanged']));
    const parsed = parseHooksFile(JSON.stringify({ hooks: { FileChanged: [{ command: 'true' }], CwdChanged: [{ command: 'true' }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual([]);
    expect(listedHooks({ hooks: parsed.hooks })).toEqual([
      { event: 'FileChanged', command: 'true' },
      { event: 'CwdChanged', command: 'true' },
    ]);
  });

  it('runs a FileChanged hook for the matching path and ignores its exit code', async () => {
    const marker = path.join(repo, 'changed');
    const config = await trusted({ FileChanged: [{ matcher: 'src/a.ts', command: `touch ${marker}; exit 7` }] });
    await runFileChangedHooks(config, { root: repo, runId: 'r', path: 'src/a.ts', tool: 'edit_file' });
    const { stat } = await import('node:fs/promises');
    await expect(stat(marker)).resolves.toBeTruthy();
    await rm(marker);
    await runFileChangedHooks(config, { root: repo, runId: 'r', path: 'src/b.ts', tool: 'edit_file' });
    await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('runs a CwdChanged hook after the working folder changes', async () => {
    const marker = path.join(repo, 'cwd');
    const config = await trusted({ CwdChanged: [{ command: `touch ${marker}` }] });
    await runCwdChangedHooks(config, { root: repo, runId: 'r', cwd: path.join(repo, 'wt'), previous: repo });
    const { stat } = await import('node:fs/promises');
    await expect(stat(marker)).resolves.toBeTruthy();
  });
});
