import { describe, expect, it } from 'vitest';
import { exportedNames, importedFiles, publicInterface } from '../publicInterface';

describe('what a caller of a CommonJS file can see', () => {
  it('is what the exported object holds, whatever each part is called inside', () => {
    const text = `const LIMIT = 3;
function add(a, b = 1) { return secret(a) + b; }
const load = async (file) => file;
function secret(x) { return x; }
class Store { open(name) { return name; } }
module.exports = { LIMIT, add, read: load, 'Store': Store, close() { return 1; } };`;
    expect(exportedNames(text)).toEqual(['LIMIT', 'add', 'read', 'Store', 'close']);
    const shown = publicInterface('a.js', text);
    expect(shown).toBe(`// A CommonJS module: load it with require().
export const LIMIT = 3;
export function add(a, b = 1);
export async function read(file);
export class Store {
  open(name);
}
export function close();`);
    expect(shown).not.toContain('secret');
  });

  it('is each name set on exports, and what hangs on the one value it exports', () => {
    expect(exportedNames('exports.one = (a) => a;\nmodule.exports.two = 2;\nexports.default = 1;')).toEqual(['one', 'two']);
    const text = `function total(task) { return 1; }
const score = total;
score.half = (value) => value;
other.half2 = 1;
score.score = score;
module.exports = score;
module.exports.default = score;`;
    expect(publicInterface('score.js', text)).toBe('// A CommonJS module: load it with require().\nexport function score(task);\nexport function half(value);');
    expect(exportedNames('const a = b;\nconst b = a;\nmodule.exports = a;')).toEqual(['a']);
  });

  it('leaves ES modules as they were, and finds what a file requires', () => {
    expect(publicInterface('a.ts', '// exports nothing else\nexport function f(a: string) { return a; }')).toBe('export function f(a: string);');
    expect(exportedNames('export const exports1 = 1;\nexport class B {}')).toEqual(['exports1', 'B']);
    expect(importedFiles('src/a.js', "const { x } = require('./b');\nrequire('node:fs');", new Set(['src/b.js']))).toEqual(['src/b.js']);
  });
});
