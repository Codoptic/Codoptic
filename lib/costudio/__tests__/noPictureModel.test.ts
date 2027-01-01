import { beforeEach, describe, expect, it, vi } from 'vitest';

const now = vi.hoisted(() => ({ route: {} as Record<string, unknown>, queued: [] as string[] }));
vi.mock('@/lib/media/catalog', async (original) => ({ ...(await original<typeof import('@/lib/media/catalog')>()), chooseRoute: () => now.route }));
vi.mock('../jobs', async (original) => {
  const real = await original<typeof import('../jobs')>();
  return { ...real, JobQueue: class { registerRunner() {} async start() {} async enqueue(_kind: string, _film: string, opts: { shot: string }) { now.queued.push(opts.shot); return { id: `job-${opts.shot}` }; } } };
});

import { createProject, changeProject, readProject } from '../store';
import { filmPort } from '../service';
import { PAID_ONLY_LINE } from '../still';
import { runFilmTool } from '../agent/tools';

/** The film agent said "Making 6 pictures" on a Mac with no picture model; every job then failed at once (2 January 2027). */
describe('the film agent and a Mac that cannot make pictures', () => {
  let film = '';
  beforeEach(async () => {
    now.queued = [];
    film = (await createProject({ idea: 'A bakery opens at dawn.' })).id;
    await changeProject(film, { rev: 0, requestId: 'r1', by: 'person', ops: [{ op: 'add_shot', shot: { picture: 'door' } }] });
  });
  const ask = async () => runFilmTool('make_stills', {}, filmPort({ projectId: film, words: 'pictures' }), { shape: null, rate: 170 });

  it('says why and starts nothing when no model is usable, or only a paid one', async () => {
    for (const [route, why] of [[{ error: 'No picture model is usable.' }, 'No picture model is usable.'], [{ tier: 'paid' }, PAID_ONLY_LINE]] as const) {
      now.route = route;
      const out = await ask();
      expect(out.text).toContain(`No picture was started. ${why}`);
      expect(out.text).not.toContain('Making');
      expect(await filmPort({ projectId: film, words: '' }).pictureMaker!()).toBe(false);
    }
    expect(now.queued).toEqual([]);
  });

  it('starts one picture for each shot when a free model is usable', async () => {
    now.route = { tier: 'free' };
    expect((await ask()).text).toContain('Making 1 picture.');
    expect(now.queued).toEqual([(await readProject(film))!.shots[0]!.id]);
  });
});
