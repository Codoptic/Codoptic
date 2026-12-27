import { expect, it } from 'vitest';
import { fromFirstUse } from '../grid';
import { buildSampleReport } from '../sample';

const report = (used: number[]) => {
  const whole = buildSampleReport({ days: 365 });
  return { ...whole, days: whole.days.map((day, at) => (used.includes(at) ? { ...day, tokens: 5 } : { ...day, tokens: 0 })) };
};

it('begins at the first day of use, and never shows fewer than two weeks', () => {
  const all = report([]).days.length;
  expect(fromFirstUse(report([all - 60, all - 1])).days).toHaveLength(60);
  expect(fromFirstUse(report([all - 5])).days).toHaveLength(14);
  expect(fromFirstUse(report([0])).days).toHaveLength(all);
  expect(fromFirstUse(report([])).days).toHaveLength(all);
});
