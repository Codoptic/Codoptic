/**
 * A6: words that used to vanish from a Doc. With tabs (includeTabsContent=true) the header, footer and footnote of each tab are read;
 * a person, a link to a file and a date inside a line are carried; a picture is named, so it is never silently left out.
 * Fetch is a fake: the Docs reply is the one an ordinary document with tabs gives.
 */
import { describe, expect, it } from 'vitest';
import { resolve, type Session } from '../client';
import { readDoc } from '../office';

const tabbed = {
  title: 'Plan',
  tabs: [
    {
      tabProperties: { title: 'Main' },
      documentTab: {
        headers: { h1: { content: [{ paragraph: { elements: [{ textRun: { content: 'CONFIDENTIAL\n' } }] } }] } },
        footers: { f1: { content: [{ paragraph: { elements: [{ textRun: { content: 'Page footer words\n' } }] } }] } },
        footnotes: { n1: { content: [{ paragraph: { elements: [{ textRun: { content: 'Only for 2027\n' } }] } }] } },
        body: {
          content: [
            {
              paragraph: {
                elements: [
                  { textRun: { content: 'Owner: ' } },
                  { person: { personProperties: { name: 'Pat Example', email: 'pat@example.com' } } },
                  { textRun: { content: ' due ' } },
                  { dateElement: { dateElementProperties: { displayText: '5 Jan 2027' } } },
                  { textRun: { content: ' see ' } },
                  { richLink: { richLinkProperties: { title: 'Budget sheet' } } },
                  { textRun: { content: ' ' } },
                  { inlineObjectElement: { inlineObjectId: 'img1' } },
                  { textRun: { content: '\n' } },
                ],
              },
            },
          ],
        },
      },
    },
  ],
};

function fakeDocs(doc: unknown) {
  const fetchImpl = async () => new Response(JSON.stringify(doc), { status: 200, headers: { 'content-type': 'application/json' } });
  return resolve({ fetch: fetchImpl as unknown as typeof fetch, secrets: { get: async () => 'x' } as never, timeoutMs: 5_000, now: () => 0 });
}
const session: Session = { token: { value: 'token-from-memory', expiresAt: Number.MAX_SAFE_INTEGER } };

describe('a Doc keeps what is in it', () => {
  it('the header, footer and footnote of a tab are read, with the body', async () => {
    const { text } = await readDoc(fakeDocs(tabbed), session, 'doc-1');
    expect(text).toContain('Header: CONFIDENTIAL');
    expect(text).toContain('Footer: Page footer words');
    expect(text).toContain('Footnote: Only for 2027');
  });

  it('a person, a date and a link to a file inside a line are carried, and a picture is named', async () => {
    const { text } = await readDoc(fakeDocs(tabbed), session, 'doc-1');
    expect(text).toContain('Owner: Pat Example due 5 Jan 2027 see Budget sheet');
    expect(text).toContain('[picture not read]');
  });

  it('a document with no tabs still reads its own headers', async () => {
    const plain = {
      title: 'Short',
      headers: { h1: { content: [{ paragraph: { elements: [{ textRun: { content: 'Top line\n' } }] } }] } },
      body: { content: [{ paragraph: { elements: [{ textRun: { content: 'Body\n' } }] } }] },
    };
    const { text } = await readDoc(fakeDocs(plain), session, 'doc-2');
    expect(text).toContain('Header: Top line');
    expect(text).toContain('Body');
  });
});
