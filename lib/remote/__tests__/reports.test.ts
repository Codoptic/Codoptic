import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changeJournal } from '@/lib/code-space/runtime/loopJournal/store';
import { newRecordId, saveRecord } from '@/lib/research/store';
import type { ResearchRecord } from '@/lib/research/types';
import { journalRounds, reportList, reportOpen } from '../reports';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reports-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

it('lists a saved report and opens it in full, read only', async () => {
  const id = newRecordId();
  const record = { id, question: 'Which queue suits a small team?', title: 'Queues for a small team', status: 'done', stage: 'done', stopped: false, createdAt: 1, updatedAt: 2, pid: 1, outOfScope: [], lanes: [], sources: [{ id: 's1' }], findings: [], claims: [], check: null, markdown: '# Queues\n\nUse one queue [1].' } as unknown as ResearchRecord;
  await saveRecord(record);
  const [item] = await reportList();
  expect(item).toMatchObject({ id, title: 'Queues for a small team', sourceCount: 0 });
  expect(await reportOpen(id)).toMatchObject({ id, markdown: '# Queues\n\nUse one queue [1].', stopped: false });
  expect(await reportOpen(newRecordId())).toBeNull();
  expect(await reportOpen('../../etc')).toBeNull();
});

it('shows the latest rounds of a conversation’s journal, oldest first', async () => {
  await changeJournal('s-journal', (journal) => {
    journal.rounds.push({ n: 1, startedAt: 1, entries: [{ stage: 'Investigate', at: 1, runId: 'r', summary: 'Read the login code', evidence: [] }, { stage: 'Design', at: 2, runId: 'r', summary: 'One redirect rule', evidence: [] }] });
  });
  const [round] = await journalRounds('s-journal');
  expect(round!.entries.map((entry) => entry.stage)).toEqual(['Investigate', 'Design']);
  expect(await journalRounds('nobody')).toEqual([]);
});
