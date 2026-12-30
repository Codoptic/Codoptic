import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { createDocument } from '../index';

async function wordText(input: unknown, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'form-'));
  const r = await createDocument(input, dir, name);
  expect(r.ok, JSON.stringify(r.errors)).toBe(true);
  const zip = await unzipper.Open.buffer(await readFile(r.path!));
  return (await zip.files.find((f) => f.path === 'word/document.xml')!.buffer()).toString('utf8');
}

describe('letter and meeting minutes', () => {
  it('writes a letter with the date, the recipient, a greeting, the body and a sign-off', async () => {
    const xml = await wordText({ kind: 'report', form: 'letter', title: 'Invented letter', theme: 'plain',
      letter: { date: '4 March 2027', to: ['Invented Council', '1 Example Street'], greeting: 'Dear Invented Officer', signOff: 'Kind regards', signer: 'Invented Chair' },
      pages: [{ title: 'Grant support', blocks: [{ type: 'text', text: 'Thank you for your time on the garden grant.' }, { type: 'text', text: 'We would welcome a yes by March.' }] }] }, 'letter');
    for (const part of ['4 March 2027', 'Invented Council', 'Dear Invented Officer', 'Thank you for your time', 'Kind regards', 'Invented Chair']) expect(xml).toContain(part);
    expect(xml.indexOf('Dear Invented Officer')).toBeLessThan(xml.indexOf('Thank you for your time'));
    expect(xml.indexOf('Thank you for your time')).toBeLessThan(xml.indexOf('Kind regards'));
  }, 120_000);

  it('writes minutes with the meeting details, the attendees, the agenda and an actions table', async () => {
    const xml = await wordText({ kind: 'report', form: 'minutes', title: 'Working group minutes', theme: 'plain',
      minutes: { meeting: 'Garden working group', date: '12 March 2027', place: 'Shed 2', attendees: ['Invented Chair', 'Invented Secretary'] },
      pages: [{ title: 'Agenda', blocks: [{ type: 'bullets', items: ['Grant', 'Beds'] }, { type: 'table', header: ['Owner', 'Action', 'Due'], rows: [['Invented Chair', 'Write to council', '19 March']] }] }] }, 'minutes');
    for (const part of ['Garden working group', '12 March 2027', 'Shed 2', 'Attendees', 'Invented Secretary', 'Owner', 'Write to council']) expect(xml).toContain(part);
  }, 120_000);
});
