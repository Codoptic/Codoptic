/** search_history: plain word matches in this conversation, newest first, with the flags copied from what matched. */
import { describe, expect, it } from 'vitest';
import { appendEntry, firstTic } from '../store';
import { coreTools } from '../tools/core';
import { useStateDir } from './adversary-harness';

useStateDir();

const tool = () => coreTools().find((item) => item.spec.name === 'search_history')!;
const search = (ticId: string, query: string) => tool().run({ query }, { ticId, via: 'phone' });

describe('search_history', () => {
  it('is a read, so it asks nothing', () => {
    expect(tool().describe({ query: 'x' }).kind).toBe('read');
  });

  it('gives at most ten matches, newest first, with their dates', async () => {
    const { id } = await firstTic();
    for (let i = 0; i < 12; i += 1) await appendEntry(id, { role: 'you', text: `Invoice ${i} for Harbour`, via: 'phone' });
    const result = await search(id, 'invoice');
    const lines = result.text.split('\n');
    expect(lines).toHaveLength(10);
    expect(lines[0]).toContain('Invoice 11');
    expect(lines[9]).toContain('Invoice 2 ');
    expect(result.text).not.toContain('Invoice 1 ');
    expect(lines[0]).toMatch(/\d{4}/);
  });

  it('needs every word, and ignores capitals', async () => {
    const { id } = await firstTic();
    await appendEntry(id, { role: 'you', text: 'Harbour quote is due Friday', via: 'phone' });
    await appendEntry(id, { role: 'you', text: 'Harbour invoice paid', via: 'phone' });
    expect((await search(id, 'HARBOUR invoice')).text.split('\n')).toHaveLength(1);
    expect((await search(id, 'harbour invoice')).text).toContain('invoice paid');
  });

  it('copies the private and untrusted flags from what matched, and only from that', async () => {
    const { id } = await firstTic();
    await appendEntry(id, { role: 'note', text: 'Invoice 5 for Harbour', via: 'phone' });
    await appendEntry(id, { role: 'tool', toolCallId: 'c1', toolName: 'mail_search', text: 'Mail from Sam about the Harbour job', private: true, untrusted: true });
    const mail = await search(id, 'sam');
    expect(mail).toMatchObject({ private: true, untrusted: true });
    const plain = await search(id, 'invoice 5');
    expect(plain.private).toBeUndefined();
    expect(plain.untrusted).toBeUndefined();
  });

  it('searches earlier conversations too, and marks each hit from one with its date', async () => {
    const { id } = await firstTic();
    await appendEntry(id, { role: 'you', text: 'The old secret plan', via: 'phone' });
    await appendEntry(id, { role: 'note', text: 'Started a new conversation.', fresh: true });
    await appendEntry(id, { role: 'you', text: 'A new secret note', via: 'phone' });
    const [newest, older] = (await search(id, 'secret')).text.split('\n');
    expect(newest).not.toContain('earlier conversation');
    expect(older).toContain('earlier conversation');
    expect(older).toMatch(/\d{4}/);
  });

  it('keeps each snippet short, and says nothing when no word matches', async () => {
    const { id } = await firstTic();
    await appendEntry(id, { role: 'you', text: `Harbour ${'filler text '.repeat(200)}`, via: 'phone' });
    const [line] = (await search(id, 'harbour')).text.split('\n');
    expect(line!.length).toBeLessThan(300);
    expect((await search(id, 'zebra')).text).toBe('Nothing matches, in this conversation or earlier ones.');
    expect((await tool().run({ query: '   ' }, { ticId: id, via: 'phone' })).failed).toBe(true);
  });
});
