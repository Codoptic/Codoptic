import { describe, expect, it } from 'vitest';
import { LOW_SPACE_WORDS } from '@/lib/costudio/freeSpace';
import { spaceRefusalFor } from '../runner';

const GB = 1024 * 1024 * 1024;

describe('room on the disk before a picture job', () => {
  it('refuses in plain words when the disk is nearly full, and lets the job on when there is room', async () => {
    expect(await spaceRefusalFor(async () => 1 * GB)).toBe(LOW_SPACE_WORDS);
    expect(await spaceRefusalFor(async () => 10 * GB)).toBeNull();
    expect(await spaceRefusalFor(async () => null)).toBeNull();
  });
});
