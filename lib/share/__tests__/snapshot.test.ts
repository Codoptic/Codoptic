import { describe, expect, it } from 'vitest';
import type { Design, DesignElement } from '@/lib/codesign/types';
import { buildSnapshot, ShareTooLarge, SNAPSHOT_MAX_BYTES } from '../snapshot';

/** Stand-in data only: every private word below is planted, and must not reach the shared copy. */
const el = (id: string, over: Partial<DesignElement> = {}): DesignElement => ({ id, tag: 'div', style: {}, children: [], ...over });

function design(): Design {
  const boardOne = el('root1', {
    name: 'PLANTED-LAYER-NAME',
    style: { color: 'var(--colour-accent)', 'background-image': 'asset(pic1)' },
    children: [
      el('h1x', { tag: 'h1', children: [{ text: 'Visible heading' }] }),
      el('hid', { hidden: true, children: [{ text: 'PLANTED-HIDDEN-TEXT' }] }),
      el('lnk', { tag: 'a', attrs: { href: '#board2x' }, children: [{ text: 'Go to two' }] }),
      el('lnk2', { tag: 'a', attrs: { href: '#boardOther' }, children: [{ text: 'Unchosen link' }] }),
      el('img1', { tag: 'img', attrs: { src: 'asset:pic1', alt: 'A picture' }, children: [] }),
      el('evt', { tag: 'div', attrs: { onclick: 'PLANTED-SCRIPT()' }, children: [{ text: 'no script' }] }),
    ],
  });
  const boardTwo = el('root2', { children: [{ text: 'Second board' }] });
  const boardOther = el('rootO', { children: [{ text: 'PLANTED-OTHER-BOARD' }] });
  return {
    format: 1,
    id: 'a'.repeat(16),
    title: 'Plan for the spring launch',
    revision: 7,
    pages: [{ id: 'p1', name: 'PLANTED-PAGE-NAME' }],
    boards: [
      { id: 'board1x', name: 'One', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root: boardOne, notes: 'PLANTED-SPEAKER-NOTE', guides: [{ kind: 'grid', size: 8 }], fill: { layout: 'PLANTED-FILL', theme: 't', size: 's', words: ['PLANTED-FILL-WORD'] } as never },
      { id: 'board2x', name: 'Two', page: 'p1', kind: 'slide', x: 0, y: 0, w: 800, h: 600, root: boardTwo },
      { id: 'boardOther', name: 'PLANTED-OTHER-NAME', page: 'p1', kind: 'free', x: 0, y: 0, w: 100, h: 100, root: boardOther },
    ],
    notes: [{ id: 'n1', text: 'PLANTED-CANVAS-NOTE' } as never],
    tokens: [{ name: 'colour-accent', value: '#0a7', kind: 'colour' }],
    tweaks: [],
    states: { open: 'closed' },
    components: [],
    comments: [{ id: 'c1', board: 'board1x', at: [0, 0], text: 'PLANTED-COMMENT', by: 'person', createdAt: 1 } as never],
    assets: {
      pic1: { file: 'PLANTED-FILE-PATH.png', mime: 'image/png', name: 'PLANTED-ORIGINAL-NAME.png', w: 10, h: 10 },
    },
    createdAt: 1,
    updatedAt: 2,
  } as unknown as Design;
}

const bytes = (mime: string) => ({ mime, base64: Buffer.from('PNGDATA').toString('base64') });

describe('buildSnapshot', () => {
  it('keeps the chosen boards and their visible words', () => {
    const snap = buildSnapshot(design(), ['board1x', 'board2x'], () => bytes('image/png'), 99);
    expect(snap.boards.map((b) => b.name)).toEqual(['One', 'Two']);
    expect(snap.boards[0]!.html).toContain('Visible heading');
    expect(snap.title).toBe('Plan for the spring launch');
    expect(snap.revision).toBe(7);
    expect(snap.createdAt).toBe(99);
  });

  it('never carries a planted private word, even one placed in a field the copy should not hold', () => {
    const snap = buildSnapshot(design(), ['board1x', 'board2x'], () => bytes('image/png'));
    const text = JSON.stringify(snap);
    for (const word of ['PLANTED-LAYER-NAME', 'PLANTED-HIDDEN-TEXT', 'PLANTED-SPEAKER-NOTE', 'PLANTED-CANVAS-NOTE', 'PLANTED-COMMENT', 'PLANTED-FILL', 'PLANTED-FILL-WORD', 'PLANTED-FILE-PATH', 'PLANTED-ORIGINAL-NAME', 'PLANTED-SCRIPT', 'PLANTED-OTHER-BOARD', 'PLANTED-OTHER-NAME', 'PLANTED-PAGE-NAME']) {
      expect(text, word).not.toContain(word);
    }
  });

  it('renumbers boards, elements and pictures so no id of the design is in the copy', () => {
    const snap = buildSnapshot(design(), ['board1x', 'board2x'], () => bytes('image/png'));
    const text = JSON.stringify(snap);
    for (const original of ['board1x', 'board2x', 'boardOther', 'root1', 'h1x', 'pic1', 'aaaaaaaaaaaaaaaa']) {
      expect(text, original).not.toContain(original);
    }
    expect(snap.boards.map((b) => b.id)).toEqual(['b1', 'b2']);
  });

  it('links between chosen boards work; a link to an unchosen board does nothing', () => {
    const snap = buildSnapshot(design(), ['board1x', 'board2x'], () => bytes('image/png'));
    expect(snap.boards[0]!.html).toContain('href="#board=b2"');
    expect(snap.boards[0]!.html).toContain('href="#"');
    expect(snap.boards[0]!.html).not.toContain('boardOther');
  });

  it('sends only the pictures the chosen boards use, inline, and keeps the sanitised markup', () => {
    const snap = buildSnapshot(design(), ['board1x'], () => bytes('image/png'));
    expect(snap.boards[0]!.html).toContain('data:image/png;base64,');
    expect(snap.css).toContain('--asset-a1:url("data:image/png;base64,');
    expect(snap.boards[0]!.html).not.toContain('onclick');
  });

  it('refuses a picture of a type the allow-list does not carry', () => {
    const snap = buildSnapshot(design(), ['board1x'], () => bytes('image/svg+xml+evil'));
    expect(snap.boards[0]!.html).not.toContain('data:image');
  });

  it('includes only the tokens the chosen boards use', () => {
    const snap = buildSnapshot(design(), ['board1x'], () => bytes('image/png'));
    expect(snap.css).toContain('--colour-accent:#0a7');
  });

  it('refuses a copy over the size limit', () => {
    const huge = 'x'.repeat(SNAPSHOT_MAX_BYTES / 2);
    const big = (mime: string) => ({ mime, base64: huge });
    expect(() => buildSnapshot(design(), ['board1x'], () => big('image/png') as never)).toThrow(ShareTooLarge);
  });
});
