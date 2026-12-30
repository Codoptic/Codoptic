import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transcribe } from '@/lib/agent/freerouter/transcribe';
import { existsSync } from 'node:fs';
import { workerScript } from '../paths';
import { writeSpeechSettings } from '../settings';
import { LocalSpeechError } from '../worker';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'speech-nocloud-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('transcribe with On this Mac', () => {
  it('reports a local failure and never calls a cloud service', async () => {
    writeSpeechSettings({ engine: 'mac' });
    const fetchSpy = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchSpy);
    const error = await transcribe({ bytes: new Uint8Array([1, 2, 3]), mime: 'audio/webm' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalSpeechError);
    expect((error as LocalSpeechError).code).toBe('not-set-up');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('worker location', () => {
  it('finds the worker script from the project folder', () => {
    expect(existsSync(workerScript())).toBe(true);
    expect(path.basename(workerScript())).toBe('whisper_worker.py');
  });
});
