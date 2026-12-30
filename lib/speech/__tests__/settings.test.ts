import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSpeechSettings, writeSpeechSettings } from '../settings';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'speech-settings-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe('speech settings', () => {
  it('defaults to cloud with no model chosen', () => {
    expect(readSpeechSettings()).toEqual({ engine: 'cloud', model: null });
  });

  it('saves a change and keeps the other field', () => {
    writeSpeechSettings({ engine: 'mac' });
    writeSpeechSettings({ model: '/Models/whisper' });
    expect(readSpeechSettings()).toEqual({ engine: 'mac', model: '/Models/whisper' });
    expect(JSON.parse(readFileSync(path.join(dir, 'speech.json'), 'utf8'))).toEqual({ engine: 'mac', model: '/Models/whisper' });
  });

  it('ignores an engine it does not know, and a damaged file', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'speech.json'), JSON.stringify({ engine: 'cloud-but-not-really', model: '  ' }));
    expect(readSpeechSettings()).toEqual({ engine: 'cloud', model: null });
    writeFileSync(path.join(dir, 'speech.json'), '{not json');
    expect(readSpeechSettings()).toEqual({ engine: 'cloud', model: null });
  });
});
