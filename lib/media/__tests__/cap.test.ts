import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkCap, paidSpentThisMonth } from '../cap';
import { JobStore, type JobRecord } from '../store';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'media-cap-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const est = (totalUsd: number | null) => ({ count: 1, currency: 'USD' as const, totalUsd, basis: 'test' });

describe('monthly cap for paid pictures', () => {
  it('lets anything through when no cap is set', () => {
    expect(checkCap({ estimate: est(null) }, { spentUsd: 5, capUsd: undefined })).toEqual({ ok: true });
  });

  it('refuses a paid picture whose price is not known while a cap is set', () => {
    const result = checkCap({ estimate: est(null) }, { spentUsd: 0, capUsd: 10 });
    expect(result).toEqual({ ok: false, reason: 'The price is not known, so the monthly cap of $10 cannot be checked. Nothing was sent.' });
  });

  it('refuses a picture that would take this month over the cap, and allows one that fits', () => {
    expect(checkCap({ estimate: est(0.3) }, { spentUsd: 0.8, capUsd: 1 })).toMatchObject({ ok: false });
    expect(checkCap({ estimate: est(0.1) }, { spentUsd: 0.8, capUsd: 1 })).toEqual({ ok: true });
  });

  it('counts only this month\'s paid jobs that were sent', async () => {
    const store = new JobStore(root);
    const base = { owner: 'code', op: 'generate', model: 'm', provider: 'openai', count: 1, prompt: 'p', format: 'png', outputs: [], inputs: [], createdAt: '', updatedAt: '', progress: '' };
    const now = new Date();
    const thisMonth = new Date(now.getFullYear(), now.getMonth(), 2).toISOString();
    const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 20).toISOString();
    const jobs: JobRecord[] = [
      { ...base, id: 'img_a', tier: 'paid', status: 'done', estimate: est(0.2), sentAt: thisMonth } as unknown as JobRecord,
      { ...base, id: 'img_b', tier: 'paid', status: 'queued', estimate: est(0.5) } as unknown as JobRecord,
      { ...base, id: 'img_c', tier: 'paid', status: 'done', estimate: est(0.4), sentAt: lastMonth } as unknown as JobRecord,
      { ...base, id: 'img_d', tier: 'free', status: 'done', estimate: est(0), sentAt: thisMonth } as unknown as JobRecord,
    ];
    for (const job of jobs) await store.save(job);
    expect(await paidSpentThisMonth(store, now)).toBeCloseTo(0.2, 6);
  });
});

describe('the cap is enforced where a paid picture is planned', () => {
  it('refuses a paid picture with an unknown price when a cap is set, and sends nothing', async () => {
    const { planImage } = await import('../service');
    const store = new JobStore(root);
    const fetchCalls: unknown[] = [];
    const planned = await planImage(
      { prompt: 'a fox', model: 'openai/gpt-image-2.6-flare' },
      'code',
      { store, keyOf: () => 'k', baseUrlOf: () => '', fetch: (async (...a: unknown[]) => { fetchCalls.push(a); return new Response('{}'); }) as unknown as typeof fetch, availability: { key: (p) => (p === 'openai' ? 'k' : ''), localEndpoint: '' }, monthlyPaidCapUsd: 5 },
    );
    expect(planned).toEqual({ ok: false, error: 'The price is not known, so the monthly cap of $5 cannot be checked. Nothing was sent.' });
    expect(fetchCalls).toEqual([]);
  });
});
