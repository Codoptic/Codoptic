import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as chatRoute from '@/app/api/costudio/[id]/chat/route';
import * as stopRoute from '@/app/api/costudio/[id]/chat/stop/route';
import * as events from '@/app/api/costudio/[id]/events/route';
import { appendChatLine, publishChat, startLive, endLive, liveOf } from '../chat';
import { createProject } from '../store';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let dir = '';
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  dir = await fs.mkdtemp(path.join(SCRATCH, 'chat-routes-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('the chat route', () => {
  it('returns the saved lines, whether a turn runs, and its latest tool line', async () => {
    const film = await createProject({ idea: 'A harbour at dusk.' });
    await appendChatLine(film.id, { who: 'person', text: 'Make it calmer' });
    const abort = new AbortController();
    startLive(film.id, abort);
    const body = (await (await chatRoute.GET(new Request('http://localhost/x'), params(film.id))).json()) as { lines: Array<{ text: string }>; running: boolean; latest: string | null };
    expect(body.lines.map((l) => l.text)).toEqual(['Make it calmer']);
    expect(body).toMatchObject({ running: true, latest: null });
    endLive(film.id);
  });

  it('says not found for a film that does not exist, and for an id that is not one', async () => {
    const missing = await chatRoute.GET(new Request('http://localhost/x'), params('0123456789abcdef'));
    expect(missing.status).toBe(404);
    const bad = await chatRoute.GET(new Request('http://localhost/x'), params('../secrets'));
    expect(bad.status).toBe(404);
  });
});

describe('the stop route', () => {
  it('stops the turn running on a film from any window', async () => {
    const film = await createProject({ idea: 'A harbour at dusk.' });
    const abort = new AbortController();
    startLive(film.id, abort);
    const res = await stopRoute.POST(new Request('http://localhost/x', { method: 'POST' }), params(film.id));
    expect(await res.json()).toEqual({ stopped: true });
    expect(abort.signal.aborted).toBe(true);
    endLive(film.id);
  });

  it('says nothing was stopped when no turn runs', async () => {
    const film = await createProject({ idea: 'A harbour at dusk.' });
    const res = await stopRoute.POST(new Request('http://localhost/x', { method: 'POST' }), params(film.id));
    expect(await res.json()).toEqual({ stopped: false });
    expect(liveOf(film.id)).toBeNull();
  });
});

describe('the film event stream', () => {
  it('sends a chat event when the chat changes, so a window reads it again', async () => {
    const film = await createProject({ idea: 'A harbour at dusk.' });
    const res = await events.GET(new Request('http://localhost/x'), params(film.id));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    publishChat(film.id);
    let seen = '';
    while (!seen.includes('event: chat')) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value);
    }
    await reader.cancel();
    expect(seen).toContain('event: chat');
  });
});
