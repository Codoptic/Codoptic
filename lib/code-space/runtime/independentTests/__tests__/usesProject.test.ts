import { describe, expect, it } from 'vitest';
import { usesProject } from '../testBench';

const SHOW = "import { show } from './codoptic-show';\nimport { it } from 'vitest';\n";

describe('usesProject', () => {
  it('turns back a probe that shows its own input, or loads something and never uses it', () => {
    expect(usesProject(`${SHOW}it('p', async () => { await show(() => ({ text: 'a' })); });`)).toBe(false);
    expect(usesProject(`${SHOW}import { findIssue } from '@/lib/guards';\nit('p', async () => { await show(() => ({ result: 'placeholder' })); });`)).toBe(false);
    expect(usesProject(`${SHOW}const { scaleFor } = require('../services/scale');\nit('scaleFor gives the most', async () => {\n  // scaleFor('a')\n  await show(() => ({ result: { max: 9 } }));\n});`)).toBe(false);
    expect(usesProject('from codoptic_show import show\nimport pytest\nshow(lambda: 1)')).toBe(false);
  });

  it('knows a call however the module was loaded', () => {
    for (const code of [
      "import { type Step, findIssue } from '@/lib/guards';\nshow(() => findIssue(1))",
      "import guards from '../lib/guards';\nshow(() => guards.findIssue(1))",
      "import * as guards from '../lib/guards';\nshow(() => guards.findIssue(1))",
      "const { findIssue: find } = await import('@/lib/guards');\nshow(() => find(1))",
      "const require = createRequire(import.meta.url);\nconst { score } = require('../services/score.js');\nshow(() => score(1))",
      "const score = createRequire(import.meta.url)('../services/score.js');\nshow(() => score.run(1))",
      "show(async () => (await import('../lib/guards')).findIssue(1))",
      'from codoptic_show import show\nfrom app.score import run\nshow(lambda: run(1))',
    ]) expect(usesProject(code.includes('codoptic_show') ? code : SHOW + code), code).toBe(true);
  });
});
