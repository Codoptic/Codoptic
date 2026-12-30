/**
 * Sends and handled items across scheduled runs. A weekly agent that sends the same subject to the same person must send
 * again on its next occurrence. Within one occurrence a retry or a restart never sends a send twice. Two people with the
 * same subject both get theirs. An unreadable record pauses the agent instead of being treated as empty.
 */
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankAgent, type AgentSpec } from '../agents/agentFile';
import { addHandled, handledKeys, withHandled } from '../agents/handled';
import { putAgent } from '../agents/agentRoutine';
import { loadGrants, newGrant, saveGrants, type Grant } from '../agents/grants';
import { runCountingSend } from '../agents/grantRun';
import { inOccurrence } from '../agents/occurrence';

/** A scheduled run of the agent in these tests: its routine id is the one the agent lists. */
const inRun = <T,>(at: number, work: () => T) => inOccurrence(at, work, 'routine_test');
import { listTics, saveTic, ticFolder } from '../store';

const NOW = Date.now();
const DAY = 86_400_000;
const clean = { private: false, untrusted: false };
const send = { tool: 'mail_send', kind: 'send' as const };
const WEEK = 7 * DAY;
const spec = (over: Partial<AgentSpec> = {}): AgentSpec => {
  const { name: _n, ...rest } = blankAgent({ name: 'Reporter', purpose: 'Sends the weekly report.', instructions: 'Send the weekly report to Sam and Ali.', tools: ['mail_send'], sendsTo: ['sam@example.com', 'ali@example.com'], starts: ['weekly fri 17:00'], limits: { minutes: 5, steps: 10, sendsPerDay: 5 } });
  return { ...rest, ...over };
};

describe('sends belong to the occurrence they were made in', () => {
  let folder = '';
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), 'agent-occurrence-'));
    process.env.CODOPTIC_STATE_DIR = folder;
  });
  afterAll(async () => {
    delete process.env.CODOPTIC_STATE_DIR;
    await rm(folder, { recursive: true, force: true });
  });

  async function weeklyAgent(name: string): Promise<{ ticId: string; grant: Grant }> {
    const tic = await saveTic({ name, colour: 'blue', about: '', agent: { ...spec(), routineIds: ['routine_test'], paused: false } });
    const made = newGrant({ name, ...spec() }, { id: 'g1', tic: tic.id, channel: 'email', recipients: ['sam@example.com', 'ali@example.com'], dailyCap: 5, endsAt: NOW + 60 * DAY, now: NOW });
    if (!made.ok) throw new Error(made.reason);
    await saveGrants(tic.id, [made.grant]);
    return { ticId: tic.id, grant: made.grant };
  }

  const weekly = { to: ['sam@example.com'], subject: 'Weekly report', body: 'Numbers attached.' };

  it('a weekly agent sends "Weekly report" to the same person again a week later', async () => {
    const { ticId } = await weeklyAgent('Weekly one');
    const first = await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => ({ text: 'sent' }), true));
    expect(first).toMatchObject({ text: 'sent' });
    const next = await inRun(NOW + WEEK, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => ({ text: 'sent again' }), true));
    expect(next).toMatchObject({ text: 'sent again' });
    expect(next.failed).toBeFalsy();
  });

  it('a retry or a restart of the same occurrence does not send it twice', async () => {
    const { ticId } = await weeklyAgent('Weekly retry');
    let calls = 0;
    const run = async () => { calls += 1; return { text: 'sent' }; };
    await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', run, true));
    const again = await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', run, true));
    expect(calls).toBe(1);
    expect(again.text).toMatch(/already sent in this run/);
    expect(again.failed).toBeFalsy();
  });

  it('a send reserved before a crash in the same occurrence is never sent again in it', async () => {
    const { ticId } = await weeklyAgent('Weekly crash');
    // The app stops inside the send: it throws, which is recorded as unsure, so the claim is kept.
    await expect(inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => { throw new Error('app stopped'); }, true))).rejects.toThrow('app stopped');
    let calls = 0;
    const later = await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => { calls += 1; return { text: 'sent' }; }, true));
    expect(calls).toBe(0);
    expect(later.text).toMatch(/already sent in this run/);
  });

  it('a send that certainly did not leave gives its claim back, so the same occurrence may try again', async () => {
    const { ticId } = await weeklyAgent('Weekly unsent');
    const refused = await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => ({ text: 'refused before connecting', failed: true, notSent: true }), true));
    expect(refused).toMatchObject({ failed: true });
    const retry = await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => ({ text: 'sent' }), true));
    expect(retry).toMatchObject({ text: 'sent' });
  });

  it('two different people with the same subject in one run both get theirs', async () => {
    const { ticId } = await weeklyAgent('Two people');
    const sent: string[] = [];
    const sam = await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => { sent.push('sam'); return { text: 'sam sent' }; }, true));
    const ali = await inRun(NOW, () => runCountingSend(ticId, send, { ...weekly, to: ['ali@example.com'] }, clean, 'routine', async () => { sent.push('ali'); return { text: 'ali sent' }; }, true));
    expect(sam.text).toBe('sam sent');
    expect(ali.text).toBe('ali sent');
    expect(sent).toEqual(['sam', 'ali']);
  });

  it('the handled list no longer holds sends: the next run is not told not to send about them', async () => {
    const { ticId } = await weeklyAgent('Weekly words');
    await inRun(NOW, () => runCountingSend(ticId, send, weekly, clean, 'routine', async () => ({ text: 'sent' }), true));
    expect(await handledKeys(ticId)).toEqual([]);
    expect(await withHandled(ticId, 'Send the weekly report.')).toBe('Send the weekly report.');
    expect((await loadGrants(ticId))[0]!.log.length).toBeGreaterThan(0);
  });

  it('an item the agent marks as handled stays handled', async () => {
    const tic = await saveTic({ name: 'Marked', colour: 'blue', about: '', agent: { ...spec(), routineIds: ['routine_test'], paused: false } });
    await putAgent(tic.id, { ...spec(), paused: false });
    await addHandled(tic.id, 'INV-7');
    await addHandled(tic.id, 'INV-7');
    expect(await handledKeys(tic.id)).toEqual(['INV-7']);
    expect(await withHandled(tic.id, 'Chase.')).toMatch(/Already handled .*INV-7/);
  });

  it('a handled file that cannot be read pauses the agent and says why, and nothing is treated as handled', async () => {
    const tic = await saveTic({ name: 'Damaged', colour: 'blue', about: '', agent: { ...spec(), routineIds: ['routine_test'], paused: false } });
    await putAgent(tic.id, { ...spec(), paused: false });
    await mkdir(path.join(ticFolder(tic.id), 'agents'), { recursive: true });
    await writeFile(path.join(ticFolder(tic.id), 'agents', 'handled.json'), '[{"key": "INV-1", "at": ');
    await expect(withHandled(tic.id, 'Chase.')).rejects.toThrow(/cannot be read/);
    const after = (await listTics()).find((item) => item.id === tic.id)!;
    expect(after.agent?.paused).toBe(true);
    expect(after.agent?.pausedReason).toMatch(/cannot be read, so nothing was run/);
  });

  it('a write is made through a temporary file, so no half-written file is left behind', async () => {
    const tic = await saveTic({ name: 'Atomic', colour: 'blue', about: '' });
    await addHandled(tic.id, 'A');
    await addHandled(tic.id, 'B');
    const names = await readdir(path.join(ticFolder(tic.id), 'agents'));
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(JSON.parse(await readFile(path.join(ticFolder(tic.id), 'agents', 'handled.json'), 'utf8')).map((row: { key: string }) => row.key)).toEqual(['A', 'B']);
  });
});
