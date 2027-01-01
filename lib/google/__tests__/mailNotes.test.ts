/** V5_E point 5: a mail answer says plainly when only the headers and a snippet were read, so a summary does not speak of a body it never read. */
import { describe, expect, it } from 'vitest';
import { bodyOf, readWords, searchWords, type GmailPart } from '../gmail';

const text = (data: string): GmailPart => ({ mimeType: 'text/plain', body: { data: Buffer.from(data, 'utf8').toString('base64url') } });
const html: GmailPart = { mimeType: 'text/html', body: { data: Buffer.from('<p>Full invoice text</p>', 'utf8').toString('base64url') } };

describe('where the body came from', () => {
  it('reads the plain text when the message has it', () => {
    expect(bodyOf({ mimeType: 'multipart/alternative', parts: [text('Invoice 42 is due Friday.')] }, 'Invoice 42')).toEqual({ body: 'Invoice 42 is due Friday.', source: 'text' });
  });

  it('falls back to the snippet and says so when the message has only HTML', () => {
    expect(bodyOf({ mimeType: 'multipart/alternative', parts: [html] }, 'Invoice 42 is due')).toEqual({ body: 'Invoice 42 is due', source: 'snippet' });
  });

  it('says there is no text when neither exists', () => {
    expect(bodyOf({ mimeType: 'text/html', body: {} }, undefined)).toEqual({ body: '', source: 'none' });
  });
});

describe('the words the tool answers with', () => {
  it('says only the headers and a snippet were read, when the body is a snippet', () => {
    const words = readWords({ from: 'Ann <ann@example.com>', to: 'me', date: 'Mon', subject: 'Invoice', body: 'Invoice 42 is due', source: 'snippet' });
    expect(words).toContain('Only the headers and a short snippet were read');
    expect(words).toContain('Invoice 42 is due');
  });

  it('adds no note when the full text was read', () => {
    const words = readWords({ from: 'a', to: 'b', date: 'c', subject: 'd', body: 'Full text.', source: 'text' });
    expect(words).not.toContain('snippet');
  });

  it('says that a mail search read only the sender, subject and date', () => {
    expect(searchWords([{ id: 'm1', date: 'Mon', from: 'Ann', subject: 'Invoice' }])).toContain('Only the sender, subject and date of each message were read');
  });
});
