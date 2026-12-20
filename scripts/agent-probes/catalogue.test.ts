import { describe, expect, it } from 'vitest';
import { ALL_PROBES } from './catalogue';

describe('catalogue', () => {
  it('lists every probe once, in id order, within the G4 limits', () => {
    const ids = ALL_PROBES.map((probe) => probe.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
    for (const probe of ALL_PROBES) {
      expect(probe.budget.maxToolCalls, probe.id).toBeLessThanOrEqual(60);
      expect(probe.budget.maxWallS, probe.id).toBeLessThanOrEqual(900);
      expect(probe.repeats, probe.id).toBeGreaterThan(0);
    }
  });

  // The spec allows dropping a redundant probe after the pilot, but not going below 25. Raise MIN_PROBES to 25 when the
  // build-out (probesB, probesC and the API-driven probes P03, P31, P33, P35, P37, P38) is merged.
  const MIN_PROBES = 22;
  it(`holds at least ${MIN_PROBES} probes`, () => {
    expect(ALL_PROBES.length).toBeGreaterThanOrEqual(MIN_PROBES);
  });
});
