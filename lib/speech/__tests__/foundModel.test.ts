// @vitest-environment node
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backendForThisMac, venvPython } from '../paths';

const launched: string[][] = [];
vi.mock('../worker', async (original) => ({
  ...(await original<typeof import('../worker')>()),
  SpeechWorker: class {
    async transcribe(job: { args: string[] }) {
      launched.push(job.args);
      return 'words';
    }
    stop() {}
  },
}));

describe('the model used when none is chosen', () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), 'speech-'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('CODOPTIC_STATE_DIR', path.join(home, 'state'));
    mkdirSync(path.dirname(venvPython()), { recursive: true });
    writeFileSync(venvPython(), '');
    writeFileSync(path.join(home, 'ffmpeg'), '');
    chmodSync(path.join(home, 'ffmpeg'), 0o755);
    vi.stubEnv('PATH', home);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it('is a turbo model already on the Mac, not one that would have to be downloaded', async () => {
    const files = backendForThisMac() === 'mlx' ? ['config.json', 'weights.safetensors'] : ['config.json', 'model.bin'];
    const folders = ['models--org--whisper-base', 'models--org--whisper-large-v3-turbo'].map((name) => path.join(home, '.cache', 'huggingface', 'hub', name, 'snapshots', 'abc'));
    for (const folder of folders) {
      mkdirSync(folder, { recursive: true });
      for (const file of files) writeFileSync(path.join(folder, file), 'x');
    }
    const { transcribeOnMac } = await import('../local');
    expect(await transcribeOnMac({ bytes: new Uint8Array([1]), mime: 'audio/webm' })).toBe('words');
    expect(launched[0]![launched[0]!.indexOf('--model') + 1]).toBe(folders[1]);
  });
});
