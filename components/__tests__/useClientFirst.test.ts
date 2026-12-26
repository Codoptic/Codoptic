import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// The production build refuses a 'use client' that follows an import; type checks and tests do not notice (26 Dec 2026).
it("puts 'use client' before everything but comments", () => {
  const wrong: string[] = [];
  for (const root of ['app', 'components', 'lib']) {
    for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(entry)) continue;
      const text = readFileSync(path.join(root, entry), 'utf8');
      if (!/^['"]use client['"]/m.test(text)) continue;
      const code = text.replace(/^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*/, '');
      if (!/^['"]use client['"]/.test(code)) wrong.push(path.join(root, entry));
    }
  }
  expect(wrong).toEqual([]);
});
