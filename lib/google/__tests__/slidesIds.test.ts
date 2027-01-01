/**
 * A3 and C1: a presentation with slides can be made, and the stand-in refuses what Google refuses (an object id of the wrong length,
 * text at an index past the end of a new box). The stand-in is the test double, so a stand-in that accepts everything hid A3.
 */
import { describe, expect, it } from 'vitest';
import { makeSlides } from '../office';
import { accessToken, resolve, type Session } from '../client';
import { TODAYS_STORED_FORM, fakeSecrets, standIn } from './standIn';

const SLIDES = 'https://slides.googleapis.com/v1/presentations';

function setup() {
  const net = standIn();
  const r = resolve({ fetch: net.fetch, secrets: fakeSecrets({ ...TODAYS_STORED_FORM }), timeoutMs: 5_000, now: () => net.seen.at(-1)?.at ?? 0 });
  const session: Session = {};
  return { net, r, session };
}

describe('Slides are made from the document engine and converted by Drive (A3, A4)', () => {
  it('a deck with two slides is uploaded as a presentation, as a real PowerPoint file, and the answer gives its link', async () => {
    const { net, r, session } = setup();
    const made = await makeSlides(r, session, 'Pitch', ['First slide words', 'Second slide words']);
    expect(made.link).toContain('docs.google.com');
    const upload = net.seen.filter((s) => s.url.includes('/upload/drive/v3/files'));
    expect(upload).toHaveLength(1);
    const first = upload[0]!;
    expect(first.body).toContain('application/vnd.google-apps.presentation');
    expect(first.body).toContain('First slide words');
    expect(first.body.startsWith('--')).toBe(true);
    // The file part is a zip (PPTX): it starts with the local file header "PK\x03\x04".
    expect(first.body.includes('PK\u0003\u0004')).toBe(true);
    expect(net.seen.filter((s) => s.url.endsWith(':batchUpdate'))).toHaveLength(0);
  });
});

async function post(r: ReturnType<typeof resolve>, session: Session, payload: unknown) {
  const token = await accessToken(r, session);
  return r.fetch(`${SLIDES}/new-deck:batchUpdate`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
}

describe('the stand-in refuses what Google refuses', () => {
  it('an object id of four characters is refused, as the old "box0" was', async () => {
    const { r, session } = setup();
    const res = await post(r, session, { requests: [{ createShape: { objectId: 'box0', shapeType: 'TEXT_BOX' } }] });
    expect(res.status).toBe(400);
  });

  it('text at an index past the end of a new box is refused', async () => {
    const { r, session } = setup();
    const res = await post(r, session, {
      requests: [
        { createShape: { objectId: 'codoptic-box-0', shapeType: 'TEXT_BOX' } },
        { insertText: { objectId: 'codoptic-box-0', insertionIndex: 5, text: 'x' } },
      ],
    });
    expect(res.status).toBe(400);
  });

  it('a well-formed batch is accepted', async () => {
    const { r, session } = setup();
    const res = await post(r, session, { requests: [{ createSlide: { objectId: 'codoptic-page-0' } }, { createShape: { objectId: 'codoptic-box-0', shapeType: 'TEXT_BOX' } }, { insertText: { objectId: 'codoptic-box-0', insertionIndex: 0, text: 'x' } }] });
    expect(res.status).toBe(200);
  });
});
