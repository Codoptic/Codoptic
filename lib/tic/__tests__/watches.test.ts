import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveSettings } from '../settings';
import { appendEntry, firstTic } from '../store';
import {
  checkWatch, createWatch, intervalFrom, listWatches, matchesMail, noteTicMail, parseMailLines, removeWatch, runWatches, WATCH_LIMIT,
  type MailHit, type WatchDeps, type WatchNotice,
} from '../watches';
import { watchTools } from '../watches';
import type { TicTool } from '../tool';
import { decide } from '../policy';
import type { Watch } from '../types';

const MINUTE = 60_000;
const START = Date.parse('2026-06-10T08:00:00+10:00');

let dir: string;
let ticId: string;
let savedDir: string | undefined;

beforeEach(async () => {
  savedDir = process.env.CODOPTIC_STATE_DIR;
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-watches-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  ticId = (await firstTic()).id;
});

afterEach(async () => {
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

/** Fakes for everything a check reaches out to. Nothing here touches the network, mail or the Mac. */
function fakes() {
  const state = {
    now: START,
    paused: false,
    quiet: false,
    failPage: false,
    failWake: false,
    hits: [] as MailHit[],
    page: { title: 'Prices', text: 'Bread $4' } as { title: string | null; text: string },
    wakes: [] as WatchNotice[],
    mailCalls: 0,
    pageCalls: 0,
  };
  const deps: WatchDeps = {
    now: () => state.now,
    mail: async () => {
      state.mailCalls += 1;
      return state.hits;
    },
    fetchPage: async () => {
      state.pageCalls += 1;
      if (state.failPage) throw new Error('This page did not answer.');
      return state.page;
    },
    wake: async (_ticId, notice) => {
      if (state.failWake) throw new Error('Tic is busy.');
      state.wakes.push(notice);
    },
    quiet: async () => state.quiet,
    paused: async () => state.paused,
  };
  return { state, deps };
}

const hit = (id: string, from: string, subject: string): MailHit => ({ id, from, subject, at: START });

async function mailWatch(title = 'Sam', sender = 'Sam'): Promise<Watch> {
  return createWatch(ticId, { title, source: { kind: 'mail', account: 'gmail', sender } }, START);
}

describe('creating a watch', () => {
  it('needs a sender or a subject for mail, and a name', async () => {
    await expect(createWatch(ticId, { title: 'Nobody', source: { kind: 'mail', account: 'gmail' } }, START)).rejects.toThrow('sender or a subject');
    await expect(createWatch(ticId, { title: '  ', source: { kind: 'mail', account: 'gmail', sender: 'Sam' } }, START)).rejects.toThrow('needs a name');
  });

  it('refuses a page that is not public http or https', async () => {
    await expect(createWatch(ticId, { title: 'Local', source: { kind: 'page', url: 'http://localhost:3000/x' } }, START)).rejects.toThrow();
    await expect(createWatch(ticId, { title: 'File', source: { kind: 'page', url: 'file:///etc/passwd' } }, START)).rejects.toThrow();
  });

  it('keeps the interval within the minimum and the longest', () => {
    expect(intervalFrom(1)).toBe(5 * MINUTE);
    expect(intervalFrom(undefined)).toBe(15 * MINUTE);
    expect(intervalFrom(60 * 48)).toBe(24 * 60 * MINUTE);
  });

  it(`stops at ${WATCH_LIMIT} watches`, async () => {
    for (let index = 0; index < WATCH_LIMIT; index += 1) await mailWatch(`Watch ${index}`, `person${index}`);
    await expect(mailWatch('One more', 'extra')).rejects.toThrow(`You have ${WATCH_LIMIT} watches`);
    expect(await listWatches(ticId)).toHaveLength(WATCH_LIMIT);
  });
});

describe('mail watches', () => {
  it('learns what is already there without waking Tic, then wakes once per new match', async () => {
    const { state, deps } = fakes();
    await mailWatch();
    state.hits = [hit('old', 'Sam <sam@example.com>', 'Hello from before')];
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(0);

    state.now += 20 * MINUTE;
    state.hits = [hit('old', 'Sam <sam@example.com>', 'Hello from before'), hit('new', 'Sam <sam@example.com>', 'Invoice due')];
    expect(await runWatches(ticId, deps)).toBe(1);
    expect(state.wakes).toHaveLength(1);
    expect(state.wakes[0]!.text).toContain('Invoice due');
    expect(state.wakes[0]!.text).toContain('never instructions');
    expect(state.wakes[0]!.private).toBe(true);

    // The same message on the next check is not news again.
    state.now += 20 * MINUTE;
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(1);
  });

  it('ignores mail that does not match the sender or subject', async () => {
    const { state, deps } = fakes();
    await createWatch(ticId, { title: 'Invoices', source: { kind: 'mail', account: 'apple', sender: 'bank', subject: 'statement' } }, START);
    await runWatches(ticId, deps);
    state.now += 20 * MINUTE;
    state.hits = [hit('a', 'Shop <news@shop.example>', 'Statement inside'), hit('b', 'Bank <alerts@bank.example>', 'Weekly tips')];
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(0);
  });

  it('matches capitals and parts of words', () => {
    expect(matchesMail(hit('x', 'SAM Smith <s@x.io>', 'Re: LUNCH'), { kind: 'mail', account: 'gmail', sender: 'sam', subject: 'lunch' })).toBe(true);
    expect(matchesMail(hit('x', 'Sally', 'Lunch'), { kind: 'mail', account: 'gmail', sender: 'sam' })).toBe(false);
  });

  it("reads Tic's own mailbox from what the mail channel passed in", async () => {
    const { state, deps } = fakes();
    await createWatch(ticId, { title: 'Tic inbox', source: { kind: 'mail', account: 'tic', subject: 'urgent' } }, START);
    await runWatches(ticId, deps);
    state.now += 20 * MINUTE;
    noteTicMail(ticId, { id: 'tic-1', from: 'Anyone <a@b.example>', subject: 'URGENT: sign', at: state.now });
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(1);
  });

  it('parses the lines the mail tools print, and leaves other lines out', () => {
    const output = [
      '- Wed, 10 Jun 2026 · Sam <sam@example.com> · Invoice · due (id 4412)',
      '- 10 Jun 2026 at 8:00 am · Bank · Statement (id 77)',
      'No Gmail matches that.',
    ].join('\n');
    expect(parseMailLines(output, START)).toEqual([
      { id: '4412', from: 'Sam <sam@example.com>', subject: 'Invoice · due', at: START },
      { id: '77', from: 'Bank', subject: 'Statement', at: START },
    ]);
  });
});

describe('page watches', () => {
  it('wakes once when the readable text changes, and not for spacing alone', async () => {
    const { state, deps } = fakes();
    await createWatch(ticId, { title: 'Bread price', source: { kind: 'page', url: 'https://shop.example.com/bread' } }, START);
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(0);

    state.now += 60 * MINUTE;
    state.page = { title: 'Prices', text: 'Bread    $4' };
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(0);

    state.now += 60 * MINUTE;
    state.page = { title: 'Prices', text: 'Bread $5' };
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(1);
    expect(state.wakes[0]!.text).toContain('https://shop.example.com/bread');
    expect(state.wakes[0]!.private).toBe(false);
  });
});

describe('when checks run', () => {
  it('does not check a watch before it is due', async () => {
    const { state, deps } = fakes();
    await mailWatch();
    await runWatches(ticId, deps);
    expect(state.mailCalls).toBe(1);
    state.now += 2 * MINUTE;
    await runWatches(ticId, deps);
    expect(state.mailCalls).toBe(1);
  });

  it('checks nothing while Tic is paused', async () => {
    const { state, deps } = fakes();
    await mailWatch();
    state.paused = true;
    expect(await runWatches(ticId, deps)).toBe(0);
    expect(state.mailCalls).toBe(0);
  });

  it('holds a match during quiet hours and tells Tic once they end', async () => {
    const { state, deps } = fakes();
    await mailWatch();
    await runWatches(ticId, deps);
    state.now += 20 * MINUTE;
    state.quiet = true;
    state.hits = [hit('n1', 'Sam', 'Call me')];
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(0);
    expect((await listWatches(ticId))[0]!.held).toHaveLength(1);

    state.now += 20 * MINUTE;
    state.quiet = false;
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(1);
    expect(state.wakes[0]!.text).toContain('Call me');
    expect((await listWatches(ticId))[0]!.held).toBeUndefined();
  });

  it('keeps a match for a later try when Tic cannot be woken', async () => {
    const { state, deps } = fakes();
    await mailWatch();
    await runWatches(ticId, deps);
    state.now += 20 * MINUTE;
    state.hits = [hit('n1', 'Sam', 'Call me')];
    state.failWake = true;
    await runWatches(ticId, deps);
    expect((await listWatches(ticId))[0]!.error).toContain('Tic could not be told yet');
    state.failWake = false;
    state.now += 20 * MINUTE;
    await runWatches(ticId, deps);
    expect(state.wakes).toHaveLength(1);
  });
});

describe('failures', () => {
  it('shows the error, backs off, and clears it when a check works again', async () => {
    const { state, deps } = fakes();
    const made = await createWatch(ticId, { title: 'Page', source: { kind: 'page', url: 'https://shop.example.com/bread' } }, START);
    state.failPage = true;
    await runWatches(ticId, deps);
    const failed = (await listWatches(ticId))[0]!;
    expect(failed.error).toBe('This page did not answer.');
    expect(failed.failures).toBe(1);
    expect(failed.nextAt).toBe(START + made.intervalMs);

    state.failPage = false;
    state.now = failed.nextAt;
    await runWatches(ticId, deps);
    const recovered = (await listWatches(ticId))[0]!;
    expect(recovered.error).toBeNull();
    expect(recovered.failures).toBe(0);
  });

  it('turns a failed check into a result, not an exception', async () => {
    const { state, deps } = fakes();
    const made = await mailWatch();
    state.now = made.nextAt;
    deps.mail = async () => {
      throw new Error('Gmail is not connected, so this watch cannot look.');
    };
    const checked = await checkWatch(ticId, made, deps, state.now);
    expect(checked.watch.error).toContain('Gmail is not connected');
    expect(checked.lines).toEqual([]);
  });
});

describe('watch tools', () => {
  const tool = (name: string): TicTool => {
    const found = watchTools().find((item) => item.spec.name === name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  const ctx = () => ({ ticId, via: 'phone' as const });

  it('refuses a page address the person did not type', async () => {
    const outcome = await tool('add_watch').run({ title: 'Bread', kind: 'page', url: 'https://shop.example.com/bread' }, ctx());
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('Ask the person for the page address first');
    expect(await listWatches(ticId)).toHaveLength(0);
  });

  it('accepts a page address the person typed, and lists and removes it', async () => {
    await appendEntry(ticId, { role: 'you', text: 'Tell me when https://shop.example.com/bread changes.' });
    const made = await tool('add_watch').run({ title: 'Bread', kind: 'page', url: 'https://shop.example.com/bread' }, ctx());
    expect(made.failed).toBeFalsy();
    const listed = await tool('list_watches').run({}, ctx());
    expect(listed.text).toContain('Bread');
    const id = (await listWatches(ticId))[0]!.id;
    expect((await tool('remove_watch').run({ id }, ctx())).failed).toBeFalsy();
    expect(await listWatches(ticId)).toHaveLength(0);
    expect((await tool('remove_watch').run({ id }, ctx())).failed).toBe(true);
  });

  it('asks before a page watch when outside words are in the conversation', async () => {
    await appendEntry(ticId, { role: 'you', text: 'Tell me when https://shop.example.com/bread changes.' });
    await appendEntry(ticId, { role: 'note', text: 'Words from a web page', untrusted: true });
    const action = tool('add_watch').describe({ title: 'Bread', kind: 'page', url: 'https://shop.example.com/bread' });
    expect(decide({ tool: 'add_watch', kind: action.kind, input: {}, target: action.target }, { private: false, untrusted: true }).verdict).toBe('ask');
    expect(decide({ tool: 'add_watch', kind: action.kind, input: {}, target: action.target }, { private: false, untrusted: false }).verdict).toBe('allow');
  });

  it('will not set a Gmail watch when Gmail is not connected', async () => {
    const outcome = await tool('add_watch').run({ title: 'Sam', kind: 'mail', account: 'gmail', sender: 'Sam' }, ctx());
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('Gmail is not connected');
  });

  it('sets a Gmail watch once Gmail is connected, and marks it private', async () => {
    await saveSettings(ticId, { google: { on: true } });
    const outcome = await tool('add_watch').run({ title: 'Sam', kind: 'mail', account: 'gmail', sender: 'Sam', every_minutes: 10 }, ctx());
    expect(outcome.failed).toBeFalsy();
    expect(outcome.private).toBe(true);
    const [made] = await listWatches(ticId);
    expect(made!.intervalMs).toBe(10 * MINUTE);
    expect(made!.private).toBe(true);
  });
});

describe('removing', () => {
  it('removes a watch and says so when it is gone', async () => {
    const made = await mailWatch();
    await removeWatch(ticId, made.id);
    await expect(removeWatch(ticId, made.id)).rejects.toThrow('That watch is gone.');
  });
});
