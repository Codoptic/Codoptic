import { describe, expect, it } from 'vitest';
import { compile } from '@/lib/dsl/compiler';
import { rewriteDeclProp } from '@/lib/dsl/rewrite';
import { formatSourceRef, parseSourceRef } from '@/lib/dsl/sourceRef';

describe('parseSourceRef', () => {
  it('splits a path and a trailing line', () => {
    expect(parseSourceRef('lib/auth/session.ts:42')).toEqual({ path: 'lib/auth/session.ts', line: 42 });
  });

  it('keeps a file without a line, and a colon that is not followed by digits', () => {
    expect(parseSourceRef('lib/auth/session.ts')).toEqual({ path: 'lib/auth/session.ts', line: null });
    expect(parseSourceRef('weird:name.ts')).toEqual({ path: 'weird:name.ts', line: null });
    expect(parseSourceRef('a.ts:0')).toEqual({ path: 'a.ts:0', line: null });
  });

  it('reads spaces and unicode as part of the path', () => {
    expect(parseSourceRef('src/ünï dir/my file.ts:7')).toEqual({ path: 'src/ünï dir/my file.ts', line: 7 });
  });

  it('normalises backslashes and a leading ./ and formats back', () => {
    expect(parseSourceRef('.\\src\\a.ts:3')).toEqual({ path: 'src/a.ts', line: 3 });
    expect(formatSourceRef({ path: 'src/a.ts', line: 3 })).toBe('src/a.ts:3');
    expect(formatSourceRef({ path: 'src/a.ts', line: null })).toBe('src/a.ts');
  });
});

describe('source property in the DSL', () => {
  it('reads a quoted source onto the node, including spaces, unicode and a colon', () => {
    const diagram = compile('Session [source: "src/ünï dir/session store.ts:42"]\nAuth [source: "lib/auth.ts"]\nPlain');
    const byName = Object.fromEntries(diagram.nodes.map((n) => [n.name, n]));
    expect(byName.Session?.source).toBe('src/ünï dir/session store.ts:42');
    expect(byName.Auth?.source).toBe('lib/auth.ts');
    expect(byName.Plain?.source ?? null).toBeNull();
    expect(diagram.diagnostics.filter((d) => /source/.test(d.message))).toEqual([]);
  });

  it('writes a source with the existing property rewrite, quoting a value that has a colon', () => {
    const dsl = 'Session [color: blue]\nAuth';
    const next = rewriteDeclProp(dsl, 'Session', 'source', 'lib/session.ts:9');
    expect(next).toContain('source: "lib/session.ts:9"');
    expect(compile(next).nodes.find((n) => n.name === 'Session')?.source).toBe('lib/session.ts:9');
    expect(rewriteDeclProp(next, 'Session', 'source', '')).not.toContain('source');
  });
});
