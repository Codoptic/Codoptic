import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JobStore } from '@/lib/media/store';
import { makeStill, PAID_ONLY_LINE } from '../still';
import { project, shot } from './fixtures';

const SCRATCH = '/private/tmp/claude-502/s/189133563012/scratchpad/c1core';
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
});
