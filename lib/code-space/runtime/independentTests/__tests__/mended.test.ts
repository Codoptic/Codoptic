import { describe, expect, it } from 'vitest';
import { mended, type TestBench } from '../testBench';

const bench = (kind: TestBench['kind']) => ({ kind, home: '', folder: 'test', extension: '.test.js' }) as TestBench;

describe('mended', () => {
  it('makes require where a file with imports uses it', () => {
    const code = "import { show } from './codoptic-show.mjs';\nconst { score } = require('../services/score');\n";
    const text = mended(bench('node'), code);
    expect(text).toMatch(/^import \{ createRequire as codopticRequire \} from 'node:module';\nconst require = codopticRequire\(import\.meta\.url\);\n/);
    expect(text.endsWith(code)).toBe(true);
    expect(mended(bench('node'), text)).toBe(text);
  });

  it('leaves alone what needs nothing', () => {
    for (const code of ["import { a } from './a';\n", "const load = module.require('x');\n", "import { createRequire } from 'module';\nconst require = createRequire(import.meta.url);\nrequire('./a');\n"]) {
      expect(mended(bench('vitest'), code)).toBe(code);
    }
    expect(mended(bench('jest'), "require('./a');\n")).toBe("require('./a');\n");
    expect(mended(bench('pytest'), 'x = y as any\n')).toBe('x = y as any\n');
  });

  it('takes a cast to any away, so that the types are checked', () => {
    expect(mended(bench('vitest'), 'await show(() => run({ a: 1 } as any, (list as any).length));')).toBe('await show(() => run({ a: 1 }, (list).length));');
  });
});
