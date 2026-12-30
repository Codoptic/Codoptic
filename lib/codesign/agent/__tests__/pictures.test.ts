import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDesign, readDesign } from '../../store';
import { JobStore } from '@/lib/media/store';
import type { ProviderAdapter } from '@/lib/media/types';
import { pictureMaker, type PictureDeps } from '../pictures';

/** The picture service runs the fake generator only: no key, no network, and no paid route is ever reached. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-pictures-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

function fakeLocal(calls: string[]): ProviderAdapter {
  return {
    provider: 'local',
    async generate(_model, req) {
      calls.push(req.prompt);
      return [PNG];
    },
  };
}

function paidAdapter(calls: string[]): ProviderAdapter {
  return {
    provider: 'openai',
    async generate(_model, req) {
      calls.push(req.prompt);
      return [PNG];
    },
  };
}

function deps(calls: string[], local: boolean): PictureDeps {
  return {
    store: new JobStore(path.join(root, 'media')),
    adapters: { local: fakeLocal(calls) } as PictureDeps['adapters'],
    keyOf: () => '',
    baseUrlOf: () => 'http://127.0.0.1:9',
    availability: { key: () => '', localEndpoint: local ? 'http://127.0.0.1:9' : '' },
  };
}

async function design() {
  return createDesign({ title: 'Picture test' });
}

describe('place_picture through the shared picture service', () => {
  it('makes a picture on the free local route and stores it in the design', async () => {
    const d = await design();
    const calls: string[] = [];
    const made = await pictureMaker(d.id, 'code', deps(calls, true))('a loaf of sourdough on a wooden board');
    expect(made).toEqual({ assetId: expect.any(String) });
    expect(calls).toEqual(['a loaf of sourdough on a wooden board']);
    const after = await readDesign(d.id);
    expect(Object.keys(after?.assets ?? {})).toContain((made as { assetId: string }).assetId);
  });

  it('offers a paid picture with its price and makes nothing until the person says yes', async () => {
    const d = await design();
    const calls: string[] = [];
    const paidOnly: PictureDeps = { ...deps(calls, false), availability: { key: (p) => (p === 'openai' ? 'test-key' : ''), localEndpoint: '' }, adapters: { openai: paidAdapter(calls) } as PictureDeps['adapters'] };
    const maker = pictureMaker(d.id, 'code', paidOnly);
    const offer = await maker('a loaf of sourdough');
    expect(offer).toMatchObject({ offer: { jobId: expect.any(String), price: expect.stringMatching(/\$|not confirmed/), model: expect.any(String) } });
    expect(calls).toEqual([]);
    // Without the job id from the offer, a paid picture is not made.
    expect(await maker('a loaf of sourdough', 'not-an-offer')).toMatchObject({ error: expect.stringMatching(/no picture waiting/) });
    expect(calls).toEqual([]);
    // After the yes, the same job is paid for once and placed in this design.
    const jobId = (offer as { offer: { jobId: string } }).offer.jobId;
    const made = await maker('a loaf of sourdough', jobId);
    expect(made).toEqual({ assetId: expect.any(String) });
    expect(calls).toHaveLength(1);
    // The same offer cannot be paid for twice.
    expect(await maker('a loaf of sourdough', jobId)).toMatchObject({ error: expect.stringMatching(/no picture waiting/) });
    expect(calls).toHaveLength(1);
  });

  it('refuses a request the picture safety screen stops, before any job is made', async () => {
    const d = await design();
    const calls: string[] = [];
    const made = await pictureMaker(d.id, 'code', deps(calls, true))('a realistic picture of a named real person undressed');
    expect(made).toMatchObject({ error: expect.any(String) });
    expect(calls).toEqual([]);
  });

  it('turns an empty prompt into a plain error, not a job', async () => {
    const d = await design();
    expect(await pictureMaker(d.id, 'code', deps([], true))('   ')).toEqual({ error: 'Say what picture to make.' });
  });
});

