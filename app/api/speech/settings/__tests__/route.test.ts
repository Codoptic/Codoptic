import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, POST } from '../route';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'speech-route-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

const post = (body: unknown) => POST(new Request('http://localhost/api/speech/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

describe('/api/speech/settings', () => {
  it('saves On this Mac and reads it back', async () => {
    expect((await post({ engine: 'mac' })).status).toBe(200);
    expect(await (await GET()).json()).toEqual({ engine: 'mac', model: null });
  });

  it('refuses a model folder that does not exist', async () => {
    const response = await post({ model: path.join(dir, 'missing') });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toMatch(/could not be found/);
  });

  it('accepts a Hugging Face repository name as a model', async () => {
    const response = await post({ model: 'mlx-community/whisper-small-mlx' });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { model: string }).model).toBe('mlx-community/whisper-small-mlx');
  });

  it('refuses an engine it does not know', async () => {
    expect((await post({ engine: 'somewhere-else' })).status).toBe(400);
  });
});
