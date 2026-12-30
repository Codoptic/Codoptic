import { describe, expect, it } from 'vitest';
import { fillBoardTool } from '../layout-tools';
import type { ChangeRequest, ChangeResult, Design } from '../../types';
import type { ToolPort } from '../tools';

const TEA_PICTURE = 'a1b2c3d4e5f6';

function design(assets: Design['assets']): Design {
  return { format: 1, id: 'd1', title: 'Tea room', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets, createdAt: 0, updatedAt: 0 };
}

function port(d: Design) {
  const requests: ChangeRequest[] = [];
  let n = 0;
  const p: ToolPort = {
    read: () => d,
    apply: (req: ChangeRequest): ChangeResult => {
      requests.push(req);
      return { ok: true, revision: req.base + 1, applied: req.ops };
    },
    boardHtml: () => '',
    elementHtml: () => undefined,
    parseBoardHtml: () => ({ ok: false, error: 'not used' }),
    parseFragment: () => ({ ok: false, error: 'not used' }),
    measure: () => undefined,
    newId: () => `new${++n}`,
    buildPlan: async () => 'not used',
  };
  return { port: p, requests };
}

const words = { title: 'Fresh tea every Friday', lead: 'Pour a cup and stay a while.', cta: 'Visit us' };

describe('a picture slot is only drawn with a picture the design holds', () => {
  it('draws the board with the attached picture when the design holds it', async () => {
    const { port: p, requests } = port(design({ [TEA_PICTURE]: { file: 'a1b2c3d4e5f6.jpg', mime: 'image/jpeg', name: 'tea room.jpg' } }));
    const out = await fillBoardTool({ name: 'Tea room', layout: 'social-announce', size: 'square', content: { ...words, picture: { asset: TEA_PICTURE, alt: 'The tea room' } } }, p);
    expect(out.isError, out.text).toBeFalsy();
    const add = requests[0]?.ops.find((op) => op.op === 'board.add');
    expect(add && 'board' in add && JSON.stringify(add.board)).toContain(`asset:${TEA_PICTURE}`);
  });

  it('draws the board without the picture slot when the design does not hold the picture, and says so', async () => {
    const { port: p, requests } = port(design({}));
    const out = await fillBoardTool({ name: 'Tea room', layout: 'social-announce', size: 'square', content: { ...words, picture: { asset: 'ffffffffffff', alt: 'The tea room' } } }, p);
    expect(out.isError, out.text).toBeFalsy();
    expect(out.text).toMatch(/Left out the picture: ffffffffffff is not in the design/);
    const add = requests[0]?.ops.find((op) => op.op === 'board.add');
    const drawn = add && 'board' in add ? JSON.stringify(add.board) : '';
    expect(drawn).not.toContain('asset:ffffffffffff');
    expect(drawn).not.toContain('<img');
  });
});
