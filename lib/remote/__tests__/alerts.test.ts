// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { wantsAlert } from '../push';

describe('which news a phone is pushed', () => {
  it('pushes every kind to a phone that has never set its switches', () => {
    expect(wantsAlert({}, 'needs')).toBe(true);
    expect(wantsAlert({}, 'done')).toBe(true);
    expect(wantsAlert({}, 'stuck')).toBe(true);
  });

  it('stops only the kind that is switched off', () => {
    const phone = { alerts: { needs: true, done: false, stuck: true } };
    expect(wantsAlert(phone, 'done')).toBe(false);
    expect(wantsAlert(phone, 'needs')).toBe(true);
    expect(wantsAlert(phone, 'stuck')).toBe(true);
  });

  it('sends a push that is not news to every phone', () => {
    expect(wantsAlert({ alerts: { needs: false, done: false, stuck: false } })).toBe(true);
  });
});
