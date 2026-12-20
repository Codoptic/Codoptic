import { describe, expect, it } from 'vitest';
import { ALL_PROBES } from './catalogue';

describe('catalogue', () => {
  it('lists every probe once, in id order, within the G4 limits', () => {
    const ids = ALL_PROBES.map((probe) => probe.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10)));
    for (const probe of ALL_PROBES) {
      expect(probe.budget.maxToolCalls, probe.id).toBeLessThanOrEqual(60);
      expect(probe.budget.maxWallS, probe.id).toBeLessThanOrEqual(900);
      expect(probe.repeats, probe.id).toBeGreaterThan(0);
    }
  });

  // The spec allows dropping a redundant probe after the pilot, but not going below 25. The control-plane probes
  // (P31 with its reject arm P31R, P33, P35, P37, P38) are in.
  const MIN_PROBES = 25;
  it(`holds at least ${MIN_PROBES} probes`, () => {
    expect(ALL_PROBES.length).toBeGreaterThanOrEqual(MIN_PROBES);
  });
});
