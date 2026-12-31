import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentBody } from '@/lib/costudio/api';
import { useDiagramStore } from '@/lib/state/store';
import * as api from './api';

const calls: Array<{ url: string; method: string; body?: unknown }> = [];
let respond: (url: string, method: string, body: unknown) => Response = () => Response.json({});

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
    calls.push({ url, method: init?.method ?? 'GET', body });
    return respond(url, init?.method ?? 'GET', body);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const project = { id: 'abcdef0123456789', rev: 4, title: 'Bakery', shots: [] };

describe('the film calls go to the routes', () => {
  it('lists films and the trash from the list route', async () => {
    respond = (url) => Response.json({ films: url.includes('trash=1') ? [{ id: 'a' }] : [{ id: 'b' }] });
    expect((await api.listFilms()).films).toEqual([{ id: 'b' }]);
    expect((await api.listTrash()).films).toEqual([{ id: 'a' }]);
    expect(calls.map((c) => c.url)).toEqual(['/api/costudio', '/api/costudio?trash=1']);
  });

  it('sends a change with its revision and request id, and never the client-only label', async () => {
    respond = () => Response.json({ ok: true, project, changed: ['shots'], replayed: false });
    const out = await api.change(project.id, { rev: 4, requestId: 'win-1', ops: [{ op: 'set', fields: { title: 'Bakery' } }], label: 'Rename' });
    expect(out).toMatchObject({ ok: true, rev: 4 });
    expect(calls[0]).toMatchObject({ url: `/api/costudio/${project.id}`, method: 'POST' });
    expect(calls[0]?.body).toEqual({ rev: 4, requestId: 'win-1', ops: [{ op: 'set', fields: { title: 'Bakery' } }] });
  });

  it('turns a 409 into a stale result that carries the film as it is now', async () => {
    respond = () => Response.json({ ok: false, why: 'stale', error: 'Changed elsewhere.', project }, { status: 409 });
    const out = await api.change(project.id, { rev: 1, requestId: 'x', ops: [{ op: 'set', fields: {} }] });
    expect(out).toMatchObject({ ok: false, why: 'stale', project: { rev: 4 } });
  });

  it('reports a network failure as offline rather than throwing', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const out = await api.change(project.id, { rev: 1, requestId: 'x', ops: [{ op: 'set', fields: {} }] });
    expect(out).toMatchObject({ ok: false, why: 'offline' });
  });

  it('sends undo and redo with the request id and reads the film back', async () => {
    respond = () => Response.json({ ok: true, project, changed: [], replayed: false });
    const out = await api.undo(project.id, 'u-1');
    expect(out).toMatchObject({ ok: true, rev: 4 });
    expect(calls[0]).toMatchObject({ url: `/api/costudio/${project.id}/undo`, method: 'POST', body: { requestId: 'u-1' } });
    await api.redo(project.id, 'r-1');
    expect(calls[1]?.url).toBe(`/api/costudio/${project.id}/redo`);
  });

  it('reads a film and says when it is gone', async () => {
    respond = (url) => (url.endsWith('/gone') ? Response.json({ error: 'There is no such film.' }, { status: 404 }) : Response.json({ film: project, jobs: [] }));
    expect(await api.readFilm('gone')).toEqual({ missing: true });
    expect(await api.readFilm(project.id)).toEqual({ project, jobs: [] });
  });

  it('makes a still of one shot as a job and says what happened', async () => {
    respond = () => Response.json({ job: { id: 'j1' } }, { status: 202 });
    expect(await api.makePicture(project.id, 'shot1', 'p-1')).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ url: `/api/costudio/${project.id}/jobs`, body: { kind: 'still', shot: 'shot1' } });
  });

  it('exports one film job per shape, as a draft or in full', async () => {
    respond = () => Response.json({ job: { id: 'x' } }, { status: 202 });
    const out = await api.exportFilm(project.id, { formats: ['16:9', '9:16'], draft: true, requestId: 'e-1' });
    expect(out.jobs).toHaveLength(2);
    expect(calls.map((c) => c.body)).toEqual([
      { kind: 'film', format: '16:9', draft: true },
      { kind: 'film', format: '9:16', draft: true },
    ]);
  });

  it('gets the environment: ffmpeg, the picture maker, Finder and the one command', async () => {
    respond = () => Response.json({ ffmpeg: false, finder: true, ffmpegCommand: 'brew install ffmpeg', picture: { ok: false, why: 'none' } });
    expect(await api.environment()).toMatchObject({ ffmpeg: false, ffmpegCommand: 'brew install ffmpeg' });
  });

  it('keeps a file the person gave and returns its asset name', async () => {
    respond = () => Response.json({ asset: { hash: 'a'.repeat(64), kind: 'picture', mime: 'image/png', size: 3 } }, { status: 201 });
    const out = await api.uploadAsset(project.id, new File([new Uint8Array([1, 2, 3])], 'door.png', { type: 'image/png' }));
    expect(out).toEqual({ asset: 'a'.repeat(64) });
    expect(calls[0]?.url).toBe(`/api/costudio/${project.id}/assets?kind=picture`);
  });

  it('says a line in the film voice and returns the sound as an asset', async () => {
    respond = () => Response.json({ asset: 'b'.repeat(64), seconds: 1.2 }, { status: 201 });
    expect(await api.listenVoice(project.id, 'Hello there.')).toEqual({ ok: true, asset: 'b'.repeat(64) });
    expect(calls[0]).toMatchObject({ url: `/api/costudio/${project.id}/listen`, body: { text: 'Hello there.' } });
  });

  it('builds the address of a file of the film from its id and hash', () => {
    expect(api.assetUrl(project.id, 'c'.repeat(64))).toBe(`/api/costudio/${project.id}/assets/${'c'.repeat(64)}`);
  });
});

describe('the agent stream', () => {
  function stream(lines: unknown[]): Response {
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
    return new Response(text, { headers: { 'content-type': 'application/x-ndjson' } });
  }

  it('passes on the new film id, the words, tool lines, and a done', async () => {
    respond = () => stream([{ type: 'film', id: 'abcdef0123456789' }, { type: 'text', delta: 'Making it. ' }, { type: 'tool', name: 'plan_film', ok: true, summary: 'Planned 4 shots' }, { type: 'done', reason: 'answered', text: 'Made it.' }]);
    const seen: api.AgentEvent[] = [];
    useDiagramStore.getState().setProvider({ provider: 'nvidia', model: 'nvidia/some-model' });
    await api.agent({ message: 'A bakery opens.', seconds: 30, formats: ['9:16'] }, (e) => seen.push(e));
    // The model picked in the app goes with it, and the route takes every field that is sent.
    expect(calls[0]?.body).toMatchObject({ providerId: 'nvidia', model: 'nvidia/some-model' });
    expect(AgentBody.safeParse(calls[0]?.body).error).toBeUndefined();
    expect(seen).toEqual([
      { type: 'film', id: 'abcdef0123456789' },
      { type: 'text', delta: 'Making it. ' },
      { type: 'tool', summary: 'Planned 4 shots', ok: true },
      { type: 'done', reason: 'done' },
    ]);
    expect(calls[0]).toMatchObject({ url: '/api/costudio/agent', method: 'POST', body: { message: 'A bakery opens.', seconds: 30, formats: ['9:16'] } });
  });

  it('says no model is set up, with the code the page needs for its Settings link', async () => {
    respond = () => stream([{ type: 'error', code: 'no_model', message: 'No API key is set. Set up a model in Settings, then send this again.' }]);
    const seen: api.AgentEvent[] = [];
    await api.agent({ projectId: project.id, message: 'x' }, (e) => seen.push(e));
    expect(seen).toEqual([{ type: 'error', message: 'No API key is set. Set up a model in Settings, then send this again.', code: 'no_model' }]);
  });

  it('reports a stopped turn as stopped', async () => {
    respond = () => stream([{ type: 'done', reason: 'stopped', text: 'Part' }]);
    const seen: api.AgentEvent[] = [];
    await api.agent({ projectId: project.id, message: 'x' }, (e) => seen.push(e));
    expect(seen).toEqual([{ type: 'done', reason: 'stopped' }]);
  });
});

describe('the change stream', () => {
  it('passes on each change with the request that made it, and each job', () => {
    const made: Array<{ url: string; listeners: Record<string, (ev: { data: string }) => void>; closed: boolean }> = [];
    class FakeSource {
      listeners: Record<string, (ev: { data: string }) => void> = {};
      closed = false;
      constructor(public url: string) {
        made.push(this);
      }
      addEventListener(name: string, fn: (ev: { data: string }) => void) {
        this.listeners[name] = fn;
      }
      close() {
        this.closed = true;
      }
    }
    vi.stubGlobal('EventSource', FakeSource);
    const seen: api.FilmEvent[] = [];
    const stop = api.subscribe(project.id, (e) => seen.push(e));
    const source = made[0]!;
    expect(source.url).toBe(`/api/costudio/${project.id}/events`);
    source.listeners.change?.({ data: JSON.stringify({ rev: 5, requestId: 'other-window' }) });
    source.listeners.job?.({ data: JSON.stringify({ id: 'j1', state: 'done' }) });
    stop();
    expect(seen).toEqual([{ type: 'change', rev: 5, requestId: 'other-window' }, { type: 'job', job: { id: 'j1', state: 'done' } }]);
    expect(source.closed).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('the clip calls go to the clip routes', () => {
  const setup = { state: 'notSetUp', why: null, downloadBytes: 24e9, freeBytes: 80e9, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: ['Apache-2.0'] };

  it('reads the set-up state from the setup route', async () => {
    respond = () => Response.json(setup);
    expect(await api.clipSetup()).toEqual(setup);
    expect(calls[0]).toMatchObject({ url: '/api/costudio/clips/setup', method: 'GET' });
  });

  it('starts the set-up only with an explicit yes, and stops it on the stop route', async () => {
    respond = () => Response.json({ started: true });
    expect(await api.startClipSetup()).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ url: '/api/costudio/clips/setup', method: 'POST', body: { yes: true } });
    expect(await api.stopClipSetup()).toEqual({ ok: true });
    expect(calls[1]).toMatchObject({ url: '/api/costudio/clips/setup/stop', method: 'POST' });
  });

  it('reports a refused set-up with the plain sentence the server gave', async () => {
    respond = () => Response.json({ error: 'Not enough free space on this Mac.' }, { status: 409 });
    expect(await api.startClipSetup()).toEqual({ ok: false, detail: 'Not enough free space on this Mac.' });
  });

  it('queues a clip for one shot as a job, and reports the sentence when it cannot', async () => {
    respond = () => Response.json({ job: { id: 'j1' } }, { status: 202 });
    expect(await api.makeClip(project.id, 's1')).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ url: `/api/costudio/${project.id}/jobs`, method: 'POST', body: { kind: 'clip', shot: 's1' } });
    respond = () => Response.json({ error: 'This shot has no picture yet. Make a picture first.' }, { status: 409 });
    expect(await api.makeClip(project.id, 's1')).toEqual({ ok: false, detail: 'This shot has no picture yet. Make a picture first.' });
  });
});
