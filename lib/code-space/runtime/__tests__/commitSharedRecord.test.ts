import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerEntry } from '../tools/context';
import { projectStatePath } from '@/lib/code-space/projectStateDir';
import { createHash } from 'node:crypto';

// Two copies of the record module (as after a hot reload) must share one record, so a stale copy cannot overwrite a newer one.
let root: string;
let stateDir: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'shared-record-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  root = await mkdtemp(path.join(process.cwd(), '.tmp-shared-record-'));
  git('init', '-q', '-b', 'main');
  for (const name of ['a.js', 'b.js', 'c.js']) await writeFile(path.join(root, name), `${name} base\n`, 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
  delete process.env.CODOPTIC_STATE_DIR;
  vi.resetModules();
});

const entry = (before: string, after: string): LedgerEntry => ({ beforeContent: before, afterContent: after, deleted: false, existedBefore: true } as LedgerEntry);

describe('the conversation record is shared by every copy of the module', () => {
  it('a stale copy does not overwrite a newer record: all three files are kept', async () => {
    const session = 'conv-shared';
    const recordFile = projectStatePath(root, 'conversation-changes', `${createHash('sha256').update(session).digest('hex').slice(0, 24)}.json`);
    vi.resetModules();
    const one = await import('../conversationRecord');
    vi.resetModules();
    const two = await import('../conversationRecord');

    await writeFile(path.join(root, 'a.js'), 'a edited\n', 'utf8');
    await one.noteConversationChanges(root, session, new Map([['a.js', entry('a.js base\n', 'a edited\n')]]));
    await writeFile(path.join(root, 'b.js'), 'b edited\n', 'utf8');
    await two.noteConversationChanges(root, session, new Map([['b.js', entry('b.js base\n', 'b edited\n')]]));
    await writeFile(path.join(root, 'c.js'), 'c edited\n', 'utf8');
    await one.noteConversationChanges(root, session, new Map([['c.js', entry('c.js base\n', 'c edited\n')]]));

    const saved = JSON.parse(await readFile(recordFile, 'utf8')) as Record<string, unknown>;
    const keys = Object.keys(saved).map((key) => path.basename(key)).sort();
    expect(keys).toEqual(['a.js', 'b.js', 'c.js']);
  });
});
