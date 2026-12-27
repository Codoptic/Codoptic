import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadUserHooks, runPromptHooks } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';
import { carryForCompaction } from '../loopJournal/carry';
import { emptyJournal, recordEntry } from '../loopJournal/journal';
import { saveCarry, changeJournal, loadCarry } from '../loopJournal/store';

let dir: string;
const saved = { state: process.env.CODOPTIC_STATE_DIR, trust: process.env.CODOPTIC_TRUST_FILE };

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'precompact-hook-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.CODOPTIC_TRUST_FILE = path.join(dir, 'trust.json');
});
afterEach(async () => {
  if (saved.state === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved.state;
  if (saved.trust === undefined) delete process.env.CODOPTIC_TRUST_FILE; else process.env.CODOPTIC_TRUST_FILE = saved.trust;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function hooksWith(command: string | null) {
  const root = path.join(dir, 'project');
  await mkdir(path.join(root, '.agent'), { recursive: true });
  if (command) {
    await writeFile(path.join(root, '.agent', 'hooks.json'), JSON.stringify({ hooks: { PreCompact: [{ command }] } }));
    await grantHookTrust(root, (await loadUserHooks(root)).pinned!.digest);
  }
  return { root, config: await loadUserHooks(root) };
}

describe('PreCompact answers', () => {
  it('exit 2 asks to wait', async () => {
    const { root, config } = await hooksWith('echo "not yet" >&2; exit 2');
    const result = await runPromptHooks(config, 'PreCompact', { root, runId: 'r', source: 'auto' });
    expect(result.block).toBe(true);
    expect(result.reason).toMatch(/not yet/);
  });

  it('a block decision asks to wait', async () => {
    const { root, config } = await hooksWith('echo \'{"decision":"block","reason":"save first"}\'');
    const result = await runPromptHooks(config, 'PreCompact', { root, runId: 'r', source: 'auto' });
    expect(result).toMatchObject({ block: true, reason: 'save first' });
  });

  it('any other failure is only a notice, and the compaction goes on', async () => {
    const { root, config } = await hooksWith('exit 4');
    const result = await runPromptHooks(config, 'PreCompact', { root, runId: 'r', source: 'auto' });
    expect(result.block).toBe(false);
    expect(result.notice).toMatch(/exited with code 4/);
  });
});

describe('what a compaction carries', () => {
  it('has the journal digest, the open tasks and the person\'s messages word for word, and saves them', async () => {
    const sessionId = 'carry-s';
    const now = Date.now();
    await changeJournal(sessionId, (journal) => {
      const out = recordEntry(emptyJournal(sessionId, now), { stage: 'Investigate', summary: 'Read 4 files in src/lib' }, () => [], 'r', now);
      if (out.ok) { journal.rounds = out.value.journal.rounds; }
    });
    const messages = [
      { role: 'user' as const, content: 'Keep the old API, do not rename it.' },
      { role: 'user' as const, content: 'Reload note', harness: 'reload' as const },
      { role: 'assistant' as const, content: 'Working on it.' },
    ];
    const text = await carryForCompaction(sessionId, '[ ] R1 write the migration', messages);
    expect(text).toMatch(/Loop journal, 1 round/);
    expect(text).toMatch(/Open tasks, as they stand:\n\[ \] R1 write the migration/);
    expect(text).toMatch(/word for word:\nKeep the old API, do not rename it\./);
    expect(text).not.toMatch(/Reload note/);
    expect(await loadCarry(sessionId)).toBe(text);
  });

  it('with no journal and no tasks, saves nothing empty', async () => {
    const text = await carryForCompaction('carry-empty', '', []);
    expect(text).toBe('');
    expect(await loadCarry('carry-empty')).toBeNull();
    await saveCarry('carry-empty', 'kept');
    expect(await loadCarry('carry-empty')).toBe('kept');
  });
});
