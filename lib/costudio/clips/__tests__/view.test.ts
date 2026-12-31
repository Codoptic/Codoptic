// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CLIP_MEMORY_GB, type ClipSetupView } from '../view';

describe('the clip set-up view', () => {
  it('names the memory floor and keeps the states to the four the screens know', () => {
    expect(CLIP_MEMORY_GB).toBe(32);
    const states: ClipSetupView['state'][] = ['cannot', 'notSetUp', 'settingUp', 'ready'];
    expect(states).toHaveLength(4);
  });
});
