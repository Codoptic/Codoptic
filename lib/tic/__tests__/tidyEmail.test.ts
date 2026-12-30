/**
 * A tidy-up from start to finish by email: the owner's mail arrives in a fake mailbox, and the plan and the results go back as
 * replies in the same thread. The model step is stood in for by the test: "Tidy up Downloads" calls tidy_apply, "Put it back"
 * calls tidy_undo, and other "Tidy up" words plan. Mail has no buttons, so the options go out as lines to type back in a reply.
 * Made-up files in temporary folders only.
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkEmailNow, saveEmail, settleEmailReplies, stopEmail, type EmailDeps, type MailClient, type MailTransport } from '../channels/email';
import type { ask } from '../service';
import { tidyTools } from '../tidy/tools';
import type { Entry } from '../types';

const OWNER = 'owner@example.com';
const TIC_ADDRESS = 'tic.assistant@gmail.com';
const PASSWORD = 'abcdefghijklmnop';
const GOOD_AUTH = 'mx.google.com; dkim=pass header.i=@example.com; spf=pass; dmarc=pass (p=NONE sp=NONE) header.from=example.com';
const past = new Date('2026-01-01T00:00:00Z');
const TIC = 'tic_tidy_email';

let stateDir: string;
let home: string;
let downloads: string;
let previousStateDir: string | undefined;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-mail-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-mail-home-'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  for (const name of ['Invoice 1.pdf', 'setup.dmg']) {
    await writeFile(path.join(downloads, name), `bytes of ${name}`);
    await utimes(path.join(downloads, name), past, past);
  }
});

afterEach(async () => {
  stopEmail(TIC);
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Raw {
  uid: number;
  headers: string;
  body: string;
}

/** A message from the owner as the mailbox holds it, with the sender's authentication results that Tic checks. */
function raw(uid: number, body: string): Raw {
  const headers = [`From: ${OWNER}`, `To: ${TIC_ADDRESS}`, 'Subject: Tidy', `Message-ID: <m${uid}@example.com>`, `Authentication-Results: ${GOOD_AUTH}`];
  return { uid, headers: headers.join('\n'), body };
}

/** The folder as each turn left it, in order, so the checks do not race the next message. */
const folderAfterTurn: string[][] = [];

/** Stands in for the model step: picks the tidy tool for the owner's words, and writes the choices out as lines to type back. */
async function answerOne(text: string): Promise<Entry> {
  const tools = tidyTools({ home });
  const pick = (name: string) => tools.find((tool) => tool.spec.name === name)!;
  const words = text.trim();
  const outcome = /^tidy up downloads$/i.test(words)
    ? await pick('tidy_apply').run({ folder: 'Downloads' }, { ticId: TIC, via: 'email' })
    : /^put it back$/i.test(words)
      ? await pick('tidy_undo').run({}, { ticId: TIC, via: 'email' })
      : await pick('tidy_plan').run({ folder: 'Downloads' }, { ticId: TIC, via: 'email' });
  folderAfterTurn.push((await readdir(downloads)).sort());
  const options = outcome.choices?.options ?? [];
  const lines = options.length ? `\n\n${options.map((option) => `- ${option}`).join('\n')}` : '';
  return { id: `e_${Date.now()}`, at: Date.now(), role: 'tic', text: `${outcome.text}${lines}` };
}

describe('a tidy-up through email', () => {
  it('shows the plan readably with the choice as a line to type, applies it once, and puts it back', async () => {
    const messages: Raw[] = [];
    const sent: Array<{ text?: string; inReplyTo?: string; to?: string }> = [];
    const client: MailClient = {
      usable: true,
      mailboxOpen: async () => ({}),
      search: async (query) => {
        const all = messages.map((message) => message.uid);
        if (query.all) return all;
        const from = Number(/^(\d+):\*$/.exec(query.uid ?? '')?.[1] ?? 0);
        return all.filter((uid) => uid >= from);
      },
      fetchAll: async (range) =>
        messages
          .filter((message) => range.includes(message.uid))
          .map((message) => ({
            uid: message.uid,
            headers: Buffer.from(message.headers),
            bodyStructure: { type: 'multipart/mixed', childNodes: [{ type: 'text/plain', part: '1' }] },
            labels: new Set<string>(),
          })),
      download: async (uid) => {
        const message = messages.find((item) => String(item.uid) === uid);
        return { content: (async function* () { yield new TextEncoder().encode(message?.body ?? ''); })() };
      },
      on: () => undefined,
      close: () => undefined,
    };
    const transport: MailTransport = {
      sendMail: async (message) => {
        const messageId = `<tic-${sent.length + 1}@example.com>`;
        sent.push({ ...(message as object), messageId } as (typeof sent)[number]);
        return { response: '250 OK', messageId };
      },
      verify: async () => true,
      close: () => undefined,
    };
    const keys = new Map<string, string>();
    const deps: EmailDeps = {
      keychain: {
        get: async (account) => keys.get(account) ?? null,
        set: async (account, value) => void keys.set(account, value),
        remove: async (account) => void keys.delete(account),
      },
      connect: async (_config, password) => {
        if (password !== PASSWORD) throw Object.assign(new Error('no'), { authenticationFailed: true });
        return client;
      },
      transport: async () => transport,
      ask: (async (_tic: string, text: string) => answerOne(text)) as unknown as typeof ask,
      now: () => Date.parse('2026-12-28T09:00:00Z'),
    };

    await saveEmail(TIC, { address: TIC_ADDRESS, password: 'abcd efgh ijkl mnop', ownerAddress: OWNER }, deps);
    const checkWith = async (body: string) => {
      messages.push(raw(messages.length + 2, body));
      await checkEmailNow(TIC, deps);
      await settleEmailReplies();
    };
    const turns = async (count: number) => {
      for (let attempt = 0; attempt < 200 && folderAfterTurn.length < count; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };

    await checkWith('Tidy up my Downloads');
    await turns(1);
    expect(folderAfterTurn[0]).toContain('Invoice 1.pdf');
    const [plan] = sent.map((item) => String(item.text));

    // The plan arrives as a reply in the owner's thread, readable, with the choice written out to type back.
    expect(sent[0]).toMatchObject({ to: OWNER, inReplyTo: '<m2@example.com>' });
    expect(plan).toMatch(/Plan for Downloads: 2 to move\./);
    expect(plan).toMatch(/Nothing is deleted or overwritten\. Undo works for 30 days\./);
    expect(plan).toMatch(/- Tidy up Downloads\n- Change something$/);
    expect(plan).not.toMatch(/\*\*|Plan [0-9a-f]{8}|tidy_/);

    await checkWith('Tidy up Downloads');
    await turns(2);
    expect(String(sent[1]?.text)).toMatch(/Tidied 2 files in Downloads\./);
    expect(String(sent[1]?.text)).toMatch(/Put it back/);
    expect(folderAfterTurn[1]).not.toContain('Invoice 1.pdf');

    await checkWith('Tidy up Downloads');
    await turns(3);
    expect(String(sent[2]?.text)).toMatch(/already done, so nothing was moved/);
    expect(folderAfterTurn[2]).toEqual(folderAfterTurn[1]);

    await checkWith('Put it back');
    await turns(4);
    expect(String(sent[3]?.text)).toMatch(/Put back 2 files/);
    expect(folderAfterTurn[3]).toEqual(expect.arrayContaining(['Invoice 1.pdf', 'setup.dmg']));
  });
});
