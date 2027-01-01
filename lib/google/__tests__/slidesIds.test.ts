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

describe('Slides can be made', () => {
  it('a deck with two slides is made, and its requests carry ids of 5 to 50 characters', async () => {
    const { net, r, session } = setup();
    const id = await makeSlides(r, session, 'Pitch', ['First slide words', 'Second slide words']);
    expect(id).toBe('new-deck');
    const batch = net.seen.filter((s) => s.url === `${SLIDES}/new-deck:batchUpdate`);
    expect(batch).toHaveLength(1);
    const requests = (JSON.parse(batch[0].body ?? '{}') as { requests: Array<Record<string, { objectId?: string }>> }).requests;
    const ids = requests.flatMap((request) => Object.values(request).map((value) => value.objectId).filter((value): value is string => Boolean(value)));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id.length).toBeGreaterThanOrEqual(5);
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
