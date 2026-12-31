import { describe, expect, it } from 'vitest';
import { POST } from '../route';

/** Only the refusals are tested here: they stop before any provider key is read or any model is called. */
function request(body: unknown, id = '0123456789abcdef') {
  const req = new Request(`http://localhost/api/codesign/${id}/agent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ id }) });
}

describe('the design turn route', () => {
  it('refuses a design id that is not one of ours', async () => {
    const res = await request({ message: 'Hello' }, 'not-a-design');
    expect(res.status).toBe(404);
  });

  it('refuses a message that is missing or too long', async () => {
    expect((await request({})).status).toBe(400);
    expect((await request({ message: 'x'.repeat(4001) })).status).toBe(400);
  });

  it('refuses fields it does not know, so a typo cannot change the model call', async () => {
    expect((await request({ message: 'Hello', modle: 'other' })).status).toBe(400);
  });

  it('refuses more than three attachments before any model call', async () => {
    const pic = { name: 'a.png', data: 'iVBORw0KGgo=' };
    expect((await request({ message: 'Hello', attachments: [pic, pic, pic, pic] })).status).toBe(400);
  });
});
