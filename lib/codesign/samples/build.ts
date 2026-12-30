/** Turns a hand-written sample into a Design, using the core HTML reader and the named starting look's tokens. */
import { readHtml } from '../html';
import { STARTING_LOOKS } from '../agent/guidance';
import type { Board, Design, Token } from '../types';
import type { SampleDesign } from './types';

const GAP = 80;

export function buildSample(sample: SampleDesign): { design: Design; dropped: Array<{ board: string; what: string; reason: string }> } {
  const look = STARTING_LOOKS.find((l) => l.name === sample.look);
  if (!look) throw new Error(`No starting look named ${sample.look}.`);
  const tokens: Token[] = Object.entries(look.tokens).map(([name, value]) => ({ name, value, kind: tokenKind(name) }));
  const dropped: Array<{ board: string; what: string; reason: string }> = [];
  const boards: Board[] = sample.boards.map((b, i) => {
    const read = readHtml(b.html, { idPrefix: `${sample.id}${i + 1}-` });
    for (const d of read.dropped) dropped.push({ board: b.name, ...d });
    return {
      id: `b${i + 1}`,
      name: b.name,
      page: 'p1',
      kind: b.kind,
      x: i * (b.w + GAP),
      y: 0,
      w: b.w,
      h: b.h,
      fluid: b.fluid,
      root: read.root,
    };
  });
  const design: Design = {
    format: 1, id: sample.id, title: sample.title, revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards,
    notes: [], tokens, tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0,
  };
  return { design, dropped };
}

function tokenKind(name: string): Token['kind'] {
  if (name.startsWith('colour-') || name.startsWith('color-')) return 'colour';
  if (name.startsWith('font-')) return 'font';
  if (name.startsWith('radius')) return 'radius';
  if (name.startsWith('space')) return 'space';
  return 'other';
}
