import { describe, expect, it } from 'vitest';
import { probesIn } from '../tester';

const file = (n: number) => `import { it } from 'vitest';\nit('probe', async () => { await show(() => call(${n})); });`;

describe('probesIn', () => {
  it('takes each file by the id above it, fenced or not', () => {
    const found = probesIn(`=== P1\n${file(1)}\n\n=== P2 ===\n\`\`\`ts\n${file(2)}\n\`\`\`\n`, ['P1', 'P2']);
    expect([...found]).toEqual([['P1', file(1)], ['P2', file(2)]]);
  });

  it('leaves out what was not asked for, came twice or shows nothing', () => {
    const found = probesIn(`Here they are.\n=== P9\n${file(9)}\n=== P1\n${file(1)}\n=== P1\n${file(5)}\n=== P2\nI could not write this one.`, ['P1', 'P2']);
    expect([...found]).toEqual([['P1', file(1)]]);
  });
});
