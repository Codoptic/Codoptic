/**
 * The agent card shows its last runs with time and result, when a run is held by quiet hours, and any watch start still
 * waiting or failed (item 10 of the closing list). Files written directly in a temporary state folder.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentCardsOf } from '../agents/agentView';
import { blankAgent } from '../agents/agentFile';
import { putAgent, routineIdsOf } from '../agents/agentRoutine';
import { clockWords } from '../agents/words';
import { listTics, saveTic, ticFolder } from '../store';

describe('the agent card shows what it did and what is next', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-card-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  it('lists the last runs with time and result, the held reason, and the watch starts that failed', async () => {
    const tic = await saveTic({ name: 'Card Tic', colour: 'blue', about: '' });
    const { name: _n, ...rest } = blankAgent({ name: 'Card Tic', purpose: 'Writes a note.', instructions: 'Write a note.', tools: [], starts: ['every 5 minutes'] });
    await putAgent(tic.id, { ...rest, paused: false });
    const agent = (await listTics()).find((item) => item.id === tic.id)!.agent!;
    const routineId = routineIdsOf(agent)[0]!;
    const dir = ticFolder(tic.id);
    const at = Date.now() - 600_000;
    await writeFile(path.join(dir, 'routine-history.jsonl'), [
      { routineId, title: 'Card Tic', at, outcome: 'ran' },
      { routineId, title: 'Card Tic', at: at + 300_000, outcome: 'held', note: 'Held until 07:00.' },
    ].map((row) => JSON.stringify(row)).join('\n') + '\n');
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ quiet: { from: '22:00', to: '07:00' } }));
    // The next run falls inside quiet hours: 23:30 today, local time.
    const night = new Date();
    night.setHours(23, 30, 0, 0);
    const routines = JSON.parse(await readFile(path.join(dir, 'routines.json'), 'utf8')) as Array<{ id: string; nextAt: number | null }>;
    await writeFile(path.join(dir, 'routines.json'), JSON.stringify(routines.map((item) => (item.id === routineId ? { ...item, nextAt: night.getTime() } : item))));
    await mkdir(path.join(dir, 'agents'), { recursive: true });
    await writeFile(path.join(dir, 'agents', 'watch-pending.json'), JSON.stringify([{ key: 'k', event: { kind: 'file', watch: 'Invoices', id: 'x', description: 'x', at }, attempts: 3, reason: 'model unavailable' }]));

    const [card] = await agentCardsOf((await listTics()).filter((item) => item.id === tic.id), []);
    expect(card!.runs.map((run) => run.outcome)).toEqual(['held', 'ran']);
    expect(card!.runs[0]).toMatchObject({ note: 'Held until 07:00.' });
    expect(card!.nextHeld).toBe(clockWords('07:00'));
    expect(card!.watchStarts).toEqual({ waiting: 0, failed: [{ watch: 'Invoices', reason: 'model unavailable' }] });
  });
});
