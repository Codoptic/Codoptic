// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { languageForPath, LANGUAGES } from '../languages';
import { extractTags, symbolParsingAvailable } from '../tags';

// Parity build, symbol index: definitions and references read with the real tree-sitter grammars.

const defs = (tags: Awaited<ReturnType<typeof extractTags>>) => (tags?.defs ?? []).map((item) => `${item.kind}:${item.name}@${item.line}`);

describe('languages', () => {
  it('maps extensions to languages and ignores the rest', () => {
    expect(languageForPath('src/a.ts')?.id).toBe('typescript');
    expect(languageForPath('src/a.TSX')?.id).toBe('tsx');
    expect(languageForPath('a.mjs')?.id).toBe('javascript');
    expect(languageForPath('pkg/a.py')?.id).toBe('python');
    expect(languageForPath('main.go')?.id).toBe('go');
    expect(languageForPath('lib.rs')?.id).toBe('rust');
    expect(languageForPath('README.md')).toBeNull();
    expect(languageForPath('Makefile')).toBeNull();
  });
});

describe('tags from the real grammars', () => {
  it('is available in this install', async () => {
    expect(await symbolParsingAvailable()).toBe(true);
  });

  it('reads TypeScript definitions and references', async () => {
    const source = [
      "import { Bar, helper } from './bar';",
      'export interface Options { n: number }',
      'export type Id = string;',
      'export enum Color { Red }',
      'export class Foo extends Bar {',
      '  run(x: Options) { return helper(x.n) + this.other(); }',
      '}',
      'export function make(): Foo { return new Foo(); }',
      'export const build = (o: Options) => make();',
      'export const LIMIT = 5;',
    ].join('\n');
    const tags = await extractTags('src/foo.ts', source);
    expect(defs(tags)).toEqual([
      'interface:Options@2', 'type:Id@3', 'enum:Color@4', 'class:Foo@5', 'method:run@6', 'function:make@8', 'function:build@9', 'const:LIMIT@10',
    ]);
    expect(Object.keys(tags!.refs)).toEqual(expect.arrayContaining(['Bar', 'helper', 'other', 'Foo', 'Options', 'make']));
    expect(tags!.defs.find((item) => item.name === 'Foo')!.signature).toBe('export class Foo extends Bar {');
  });

  it('reads TSX components used as elements', async () => {
    const tags = await extractTags('ui/App.tsx', 'import { Button } from "./Button";\nexport function App() { return <div><Button label="x" /></div>; }\n');
    expect(defs(tags)).toEqual(['function:App@2']);
    expect(tags!.refs.Button).toBeGreaterThanOrEqual(1);
  });

  it('reads JavaScript classes, functions and arrow functions', async () => {
    const tags = await extractTags('a.js', 'class A extends B { m() {} }\nfunction f() { g(); }\nconst h = () => f();\nmodule.exports = { A, f, h };\n');
    expect(defs(tags)).toEqual(['class:A@1', 'method:m@1', 'function:f@2', 'function:h@3']);
    expect(Object.keys(tags!.refs)).toEqual(expect.arrayContaining(['B', 'g', 'f']));
  });

  it('reads Python classes, functions and calls', async () => {
    const tags = await extractTags('pkg/a.py', 'from .b import helper\n\nclass A(Base):\n    def m(self):\n        return helper(1)\n\ndef top(x):\n    return A().m()\n');
    expect(defs(tags)).toEqual(['class:A@3', 'function:m@4', 'function:top@7']);
    expect(Object.keys(tags!.refs)).toEqual(expect.arrayContaining(['helper', 'Base', 'A', 'm']));
  });

  it('reads Go functions, methods and types', async () => {
    const tags = await extractTags('main.go', 'package main\ntype Server struct{}\nfunc (s *Server) Start() { run() }\nfunc run() {}\n');
    expect(defs(tags)).toEqual(['type:Server@2', 'method:Start@3', 'function:run@4']);
    expect(tags!.refs.run).toBe(1);
  });

  it('reads Rust items', async () => {
    const tags = await extractTags('lib.rs', 'pub struct S;\npub enum E { A }\npub trait T { fn t(&self); }\npub fn go() { helper(); }\nfn helper() {}\n');
    expect(defs(tags)).toEqual(expect.arrayContaining(['struct:S@1', 'enum:E@2', 'trait:T@3', 'function:go@4', 'function:helper@5']));
    expect(tags!.refs.helper).toBe(1);
  });

  it('compiles every pattern of every grammar, so none is silently dropped', async () => {
    // A dropped pattern would lose references without any error, so each language's examples must see them all.
    for (const spec of LANGUAGES) {
      const probe = await extractTags(`x${spec.extensions[0]}`, '');
      expect(probe, spec.id).not.toBeNull();
    }
  });

  it('returns nothing for unsupported, oversized or broken input without throwing', async () => {
    expect(await extractTags('notes.md', '# hi')).toBeNull();
    expect(await extractTags('big.ts', 'x'.repeat(1024 * 1024 + 1))).toBeNull();
    const broken = await extractTags('broken.ts', 'export function ( { class }}} ');
    expect(broken === null || Array.isArray(broken.defs)).toBe(true);
  });
});
