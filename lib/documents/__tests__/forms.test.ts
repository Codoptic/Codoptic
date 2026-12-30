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

  it('starts a letter with the sender name, then the role and address', async () => {
    const xml = await wordText({ kind: 'report', form: 'letter', title: 'Invented letter', theme: 'plain',
      letter: { from: ['Invented Sender', 'Invented Role', '1 Example Street'], date: '4 March 2027', to: ['Invented Council'], greeting: 'Dear Invented Officer', signOff: 'Kind regards', signer: 'Invented Sender', signerRole: 'Invented Role' },
      pages: [{ title: 'Grant support', blocks: [{ type: 'text', text: 'Thank you for your time.' }] }] }, 'letter-head');
    const texts = [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]);
    expect(texts.slice(0, 3)).toEqual(['Invented Sender', 'Invented Role', '1 Example Street']);
    expect(texts.filter((t) => t === 'Invented Sender')).toHaveLength(2);
  }, 120_000);

  it('sets the minutes title in the same bold title style as the other files', async () => {
    const xml = await wordText({ kind: 'report', form: 'minutes', title: 'Working group minutes', theme: 'plain',
      minutes: { meeting: 'Garden working group' }, pages: [{ title: 'Agenda', blocks: [{ type: 'text', text: 'Grant.' }] }] }, 'minutes-title');
    const at = xml.indexOf('Working group minutes');
    const runStart = Math.max(xml.lastIndexOf('<w:r>', at), xml.lastIndexOf('<w:r ', at));
    const run = xml.slice(runStart, at);
    expect(run).toMatch(/<w:b\/>|<w:b w:val="(true|1)"\/>/);
    // The display size of the Word title scale is 24 pt, which is 48 half-points.
    expect(run).toMatch(/<w:sz w:val="48"\/>/);
  }, 120_000);

  it('sets the decision close under its item in bold, with no spacer paragraph between them', async () => {
    const xml = await wordText({ kind: 'report', form: 'minutes', title: 'Grant minutes', theme: 'plain',
      minutes: { meeting: 'Garden working group' }, pages: [{ title: 'Grant', blocks: [{ type: 'text', text: 'The grant form was reviewed.' }, { type: 'text', text: 'Decision: Submit by Friday.' }] }] }, 'minutes-decision');
    const a = xml.indexOf('The grant form was reviewed.');
    const b = xml.indexOf('Submit by Friday.');
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    const between = xml.slice(a, b);
    // Only the decision's own paragraph starts between the item and the decision: no empty spacer paragraph.
    expect((between.match(/<w:p[ >]/g) ?? []).length).toBe(1);
    const runStart = Math.max(xml.lastIndexOf('<w:r>', xml.indexOf('Decision:')), xml.lastIndexOf('<w:r ', xml.indexOf('Decision:')));
    expect(xml.slice(runStart, xml.indexOf('Decision:'))).toMatch(/<w:b\/>/);
  }, 120_000);

  it('keeps the last body paragraph with the closing, so the sign-off never stands alone on a page', async () => {
    const xml = await wordText({ kind: 'report', form: 'letter', title: 'Invented letter', theme: 'plain',
      letter: { from: ['Invented Sender'], date: '4 March 2027', greeting: 'Dear Invented Officer', signOff: 'Kind regards', signer: 'Invented Sender' },
      pages: [{ title: 'Grant support', blocks: [{ type: 'text', text: 'Earlier paragraph text.' }, { type: 'text', text: 'Last body paragraph text.' }] }] }, 'letter-keep');
    const at = xml.indexOf('Last body paragraph text.');
    const paraStart = xml.lastIndexOf('<w:p>', at) >= 0 ? xml.lastIndexOf('<w:p>', at) : xml.lastIndexOf('<w:p ', at);
    expect(xml.slice(paraStart, at)).toMatch(/<w:keepNext\/>/);
  }, 120_000);

  it('writes minutes with the meeting details, the attendees, the agenda and an actions table', async () => {
    const xml = await wordText({ kind: 'report', form: 'minutes', title: 'Working group minutes', theme: 'plain',
      minutes: { meeting: 'Garden working group', date: '12 March 2027', place: 'Shed 2', attendees: ['Invented Chair', 'Invented Secretary'] },
      pages: [{ title: 'Agenda', blocks: [{ type: 'bullets', items: ['Grant', 'Beds'] }, { type: 'table', header: ['Owner', 'Action', 'Due'], rows: [['Invented Chair', 'Write to council', '19 March']] }] }] }, 'minutes');
    for (const part of ['Garden working group', '12 March 2027', 'Shed 2', 'Attendees', 'Invented Secretary', 'Owner', 'Write to council']) expect(xml).toContain(part);
  }, 120_000);
});
