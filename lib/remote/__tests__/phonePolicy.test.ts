// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { phoneAutonomy, phonePolicy, setPhonePolicy } from '../phonePolicy';

let dir = '';
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'phone-policy-'));
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
});

describe('the phone changes policy', () => {
  it('starts as auto, the same as phone runs already used', () => {
    expect(phonePolicy()).toBe('auto');
    expect(phoneAutonomy()).toBe('auto_safe_tools');
  });

  it('review each change proposes edits on the next run', () => {
    expect(setPhonePolicy('manual')).toBe('manual');
    expect(phonePolicy()).toBe('manual');
    expect(phoneAutonomy()).toBe('suggest_only');
  });
});
