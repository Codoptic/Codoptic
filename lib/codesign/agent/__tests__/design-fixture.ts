import type { Design } from '../../types';

/** An empty design in memory, for the tests that draw one board. */
export function createDesignForTest(): Design {
  return { format: 1, id: 'fixture', title: 'Fixture', revision: 1, pages: [{ id: 'p1', name: 'Page 1' }], boards: [], notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 };
}
