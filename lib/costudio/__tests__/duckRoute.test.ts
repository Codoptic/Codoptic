import { beforeEach, describe, expect, it, vi } from 'vitest';
import { project } from './fixtures';

const duck = vi.hoisted(() => ({ filmDuckCurve: vi.fn() }));
const store = vi.hoisted(() => ({ readProject: vi.fn() }));
vi.mock('@/lib/costudio/duck', () => duck);
vi.mock('@/lib/costudio/store', async (original) => ({ ...(await original<typeof import('../store')>()), readProject: store.readProject }));

import { GET } from '@/app/api/costudio/[id]/duck/route';

const film = { ...project(), id: '0123456789abcdef' };
const get = () => GET(new Request('http://127.0.0.1/'), { params: Promise.resolve({ id: film.id }) });

describe('the duck curve route', () => {
  beforeEach(() => {
    store.readProject.mockResolvedValue(film);
  });

  it('a film with no voice has an empty curve', async () => {
    duck.filmDuckCurve.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  it('a curve that could not be made is a failure, not a film with no voice', async () => {
    duck.filmDuckCurve.mockRejectedValue(new Error('ffmpeg is missing'));
    expect((await get()).status).toBe(503);
  });
});
