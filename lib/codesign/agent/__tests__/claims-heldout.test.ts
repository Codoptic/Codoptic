import { describe, it } from 'vitest';
import { inventedFacts } from '../invented';
import type { Board, Design, DesignElement } from '../../types';
import { CLAIM_BRIEF } from './claims-labelled';
import { HELDOUT_SET } from './claims-heldout';

function design(text: string): Design {
  const p = { id: 'e1', tag: 'p', style: {}, children: [{ text }] } as unknown as DesignElement;
  const board = { id: 'b1', name: 'Problem', page: 'p1', x: 0, y: 0, w: 1280, h: 720, kind: 'slide', root: { id: 'r', tag: 'div', style: {}, children: [p] } } as unknown as Board;
  return { format: 1, id: 'd1', title: 'Demo', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [board], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as unknown as Design;
}
const flagged = (text: string) => inventedFacts(design(text), CLAIM_BRIEF).some((s) => s.facts.length > 0);

/** Report only: the held-out estimate, printed for the report. It sets no bar, so it cannot be tuned to pass. */
describe('claim check: held-out estimate (report only)', () => {
  it('prints the held-out counts', () => {
    const invented = HELDOUT_SET.filter(([, l]) => l === 'invented');
    const good = HELDOUT_SET.filter(([, l]) => l !== 'invented');
    const missed = invented.filter(([t]) => !flagged(t)).map(([t]) => t);
    const wrong = good.filter(([t]) => flagged(t)).map(([t]) => t);
    console.info(`heldout: invented ${invented.length}, caught ${invented.length - missed.length} (${(((invented.length - missed.length) / invented.length) * 100).toFixed(1)}%); good ${good.length}, wrongly flagged ${wrong.length} (${((wrong.length / good.length) * 100).toFixed(1)}%)`);
    console.info(`heldout missed: ${missed.join(' | ')}`);
    console.info(`heldout wrongly flagged: ${wrong.join(' | ')}`);
  });
});
