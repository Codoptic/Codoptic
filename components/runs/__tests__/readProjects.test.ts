import { afterEach, describe, expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/code-space/persistence', () => ({ readCodeSpaceProjects: async () => opened.list }));

import { readProjects } from '../runsApi';

// Live check, 25 Dec 2026: the Runs page said "Open a project in Code Space first" with a project open, so reviews,
// comparisons, schedules and lessons could not be used. It asked only the server, and opening a folder never tells the server.
describe('the projects offered on the Runs page', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are the ones opened in this browser, newest first, then the server\'s, each folder once', async () => {
    opened.list = [
      { id: 'old', name: 'old', rootPath: '/w/old', updatedAt: 1 },
      { id: 'new', name: 'new', rootPath: '/w/new', updatedAt: 2 },
      { id: 'zip', name: 'no folder', updatedAt: 3 },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ projects: [{ id: 's1', name: 'new again', rootPath: '/w/new' }, { id: 's2', name: 'api', rootPath: '/w/api' }] })));
    expect((await readProjects()).map((project) => project.id)).toEqual(['new', 'old', 's2']);
  });

  it('still lists the opened ones when the server cannot answer', async () => {
    opened.list = [{ id: 'a', name: 'a', rootPath: '/w/a', updatedAt: 1 }];
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect((await readProjects()).map((project) => project.id)).toEqual(['a']);
  });
});
