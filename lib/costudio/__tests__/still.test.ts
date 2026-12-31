import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JobStore } from '@/lib/media/store';
import { makeStill, PAID_ONLY_LINE } from '../still';
import { project, shot } from './fixtures';

const SCRATCH = path.join(os.tmpdir(), 'costudio-tests');
let root = '';

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'still-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const base = (keys: Record<string, string>) => ({
  store: new JobStore(path.join(root, 'media')),
  keyOf: (p: string) => keys[p] ?? '',
  baseUrlOf: () => '',
  availability: { key: (p: 'local' | 'freerouter' | 'openai' | 'gemini' | 'openrouter') => keys[p] ?? '', localEndpoint: '' },
});

describe('makeStill', () => {
  it('says one plain line when no picture model is set up', async () => {
    const still = makeStill(base({}));
    const made = await still(new AbortController().signal, { project: project(), shot: shot('s1'), format: '16:9' });
    expect(made.ok).toBe(false);
    if (made.ok) return;
    expect(made.says).not.toContain('\n');
    expect(made.says).toMatch(/Settings/);
  });

  it('refuses a paid-only route with one plain line and leaves no paid job waiting', async () => {
    const env = base({ openai: 'test-key-not-real' });
    const still = makeStill(env);
    const made = await still(new AbortController().signal, { project: project(), shot: shot('s1'), format: '16:9' });
    expect(made).toEqual({ ok: false, says: PAID_ONLY_LINE });
    const left = (await env.store.list()).filter((j) => j.status === 'needs_approval' || j.status === 'queued');
    expect(left).toEqual([]);
  });

  it('asks for the shape of the film, and a new picture for each new take', async () => {
    const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
    const asked: Array<{ aspect?: string; seed?: number }> = [];
    const env = {
      ...base({}),
      baseUrlOf: () => 'http://127.0.0.1:1',
      adapters: { local: { provider: 'local' as const, generate: async (_m: unknown, req: { aspect?: string; seed?: number }) => { asked.push(req); return [png]; } } },
    };
    env.availability.localEndpoint = 'http://127.0.0.1:1';
    const still = makeStill(env as never);
    const film = project();
    const first = shot('s1');
    const take = { id: 't', kind: 'still' as const, asset: 'a', mime: 'image/png', width: 1, height: 1, by: '', prompt: '', costCents: 0, at: 1 };
    const signal = new AbortController().signal;
    expect((await still(signal, { project: film, shot: first, format: '9:16' })).ok).toBe(true);
    expect((await still(signal, { project: film, shot: { ...first, takes: [take] }, format: '9:16' })).ok).toBe(true);
    expect(asked.map((a) => a.aspect)).toEqual(['9:16', '9:16']);
    expect(asked[1]!.seed).not.toBe(asked[0]!.seed);
  });
});
