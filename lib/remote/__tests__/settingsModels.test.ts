import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PHONE_MODELS } from '../options';
import { modelsView, phoneDefaults, savePhoneDefaults } from '../settingsModels';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-phone-defaults-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe('the phone defaults for new sessions', () => {
  it('start with the Mac default and effort Off until they are saved', () => {
    expect(phoneDefaults()).toEqual({ model: '', effort: 'off' });
  });

  it('are kept on this Mac and read back for the next session', async () => {
    await savePhoneDefaults({ model: PHONE_MODELS[1]!, effort: 'high' });
    expect(phoneDefaults()).toEqual({ model: PHONE_MODELS[1], effort: 'high' });
    expect(modelsView().defaults).toEqual({ model: PHONE_MODELS[1], effort: 'high' });
  });

  it('reads a saved on/off default from before levels: on is Medium, off is Off', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const dir = process.env.CODOPTIC_STATE_DIR!;
    mkdirSync(`${dir}/phone`, { recursive: true });
    writeFileSync(`${dir}/phone/defaults.json`, JSON.stringify({ model: '', thinking: true }));
    expect(phoneDefaults()).toEqual({ model: '', effort: 'medium' });
    writeFileSync(`${dir}/phone/defaults.json`, JSON.stringify({ model: '', thinking: false }));
    expect(phoneDefaults()).toEqual({ model: '', effort: 'off' });
  });

  it('ignore a file that does not hold a model the phone may use', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    mkdirSync(path.join(dir, 'phone'), { recursive: true });
    writeFileSync(path.join(dir, 'phone', 'defaults.json'), JSON.stringify({ model: 'not-a-model', thinking: true }));
    expect(phoneDefaults()).toEqual({ model: '', effort: 'off' });
  });
});
