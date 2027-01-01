import { describe, expect, it } from 'vitest';
import { numberChoices } from '../choices';
import { readNumber } from '../measure';

/** Ten outputs in the shapes a person's measure prints. The number picked on the first output is read from the second, which has other values. */
const CASES: Array<{ name: string; first: string; second: string; pick: number; expect: number }> = [
  { name: 'npm build', first: 'vite v5.4 building for production...\n✓ 42 modules transformed.\n✓ built in 1.23s\n', second: 'vite v5.4 building for production...\n✓ 57 modules transformed.\n✓ built in 2.87s\n', pick: 1.23, expect: 2.87 },
  { name: 'vitest summary', first: ' Test Files  3 passed (3)\n      Tests  12 passed (12)\n   Duration  1.45s\n', second: ' Test Files  3 passed (3)\n      Tests  15 passed (15)\n   Duration  0.98s\n', pick: 1.45, expect: 0.98 },
  { name: 'hyperfine', first: 'Time (mean ± σ):     12.3 ms ±   0.4 ms    [User: 10.1 ms, System: 1.2 ms]\n', second: 'Time (mean ± σ):     9.8 ms ±   0.3 ms    [User: 8.1 ms, System: 1.0 ms]\n', pick: 12.3, expect: 9.8 },
  { name: 'pytest', first: '=== 3 failed, 41 passed in 2.35s ===\n', second: '=== 0 failed, 44 passed in 1.90s ===\n', pick: 2.35, expect: 1.9 },
  { name: 'lighthouse JSON', first: '{"categories":{"performance":{"score":0.92}},"timing":{"total":2100}}', second: '{"categories":{"performance":{"score":0.97}},"timing":{"total":1800}}', pick: 0.92, expect: 0.97 },
  { name: 'du', first: '48\t./src\n12\t./docs\n', second: '52\t./src\n9\t./docs\n', pick: 48, expect: 52 },
  { name: 'wc', first: '  12  340  2048 notes.txt\n', second: '  30  910  4096 notes.txt\n', pick: 340, expect: 910 },
  { name: 'table', first: '| name | ms |\n| a | 12 |\n| b | 9 |\n', second: '| name | ms |\n| a | 14 |\n| b | 7 |\n', pick: 12, expect: 14 },
  { name: 'percentage', first: 'Coverage: 87.5%\n', second: 'Coverage: 91.2%\n', pick: 87.5, expect: 91.2 },
  { name: 'thousands marks', first: 'Requests: 1,234 ms\n', second: 'Requests: 987 ms\n', pick: 1234, expect: 987 },
];

describe('number choices for the measure card (V2 piece 3)', () => {
  for (const item of CASES) {
    it(`${item.name}: the pressed number's rule reads the same number from another output`, () => {
      const choice = numberChoices(item.first).find((candidate) => candidate.value === item.pick);
      expect(choice, `no choice for ${item.pick}`).toBeDefined();
      const read = readNumber(item.second, choice!.rule);
      expect(read).toEqual({ ok: true, value: item.expect });
    });
  }

  it('a number that appears twice on a line picks the one pressed', () => {
    const first = '12 passed, 3 failed\n';
    const second = '15 passed, 0 failed\n';
    const choice = numberChoices(first).find((candidate) => candidate.value === 3);
    expect(choice).toBeDefined();
    expect(readNumber(second, choice!.rule)).toEqual({ ok: true, value: 0 });
    const first12 = numberChoices(first).find((candidate) => candidate.value === 12);
    expect(readNumber(second, first12!.rule)).toEqual({ ok: true, value: 15 });
  });

  it('offers only rules that read exactly one number in the output they came from', () => {
    const repeated = 'ms: 4\nms: 5\n';
    expect(numberChoices(repeated).every((choice) => readNumber(repeated, choice.rule).ok)).toBe(true);
    expect(numberChoices(repeated).map((choice) => choice.value)).not.toContain(4);
  });

  it('does not offer the parts of a version as a measure', () => {
    const choices = numberChoices('> bench-sample@1.0.0 bench\ntime: 120 ms\n');
    expect(choices.map((choice) => choice.value)).toEqual([120]);
  });

  it('keeps the JSON path of each number', () => {
    const choices = numberChoices('{"bench":{"time":12.5,"name":"x"}}');
    expect(choices).toEqual([{ value: 12.5, context: 'bench.time: 12.5', rule: { kind: 'json', path: ['bench', 'time'] } }]);
  });
});
