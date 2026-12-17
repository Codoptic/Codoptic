import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Client bundles must never reach Node-only modules. A client component once imported a stage
 * label from fixPipeline.ts, which pulled in the provider key pool (node:fs) and broke the whole
 * page at build time; typecheck and unit tests could not see it. This walks the static import
 * graph from every "use client" file and fails on any Node built-in.
 */
const ROOT = process.cwd();
const NODE_BUILTIN = /^(node:|fs$|fs\/|child_process$|path$|os$|crypto$|net$|tls$|http$|https$|worker_threads$|stream$|zlib$)/;
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.') || name === '__tests__') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(full);
  }
  return out;
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? path.join(ROOT, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function stripTypeOnly(source: string): string {
  return source.replace(/import\s+type\s[^;]+;/g, '').replace(/export\s+type\s[^;]+;/g, '');
}

describe('client bundle boundary', () => {
  it('no "use client" module reaches a Node built-in through static imports', () => {
    const files = ['app', 'components', 'lib'].flatMap((dir) => walk(path.join(ROOT, dir)));
    const clients = files.filter((file) => /^\s*['"]use client['"]/.test(readFileSync(file, 'utf8')));
    const violations: string[] = [];
    for (const entry of clients) {
      const seen = new Map<string, string | null>([[entry, null]]);
      const queue = [entry];
      while (queue.length) {
        const file = queue.shift()!;
        const source = stripTypeOnly(readFileSync(file, 'utf8'));
        for (const match of source.matchAll(IMPORT_RE)) {
          const spec = match[1]!;
          if (NODE_BUILTIN.test(spec)) {
            const chain: string[] = [];
            for (let at: string | null = file; at; at = seen.get(at) ?? null) chain.unshift(path.relative(ROOT, at));
            violations.push(`${chain.join(' -> ')} -> ${spec}`);
            continue;
          }
          const next = resolveImport(file, spec);
          if (next && !seen.has(next)) {
            seen.set(next, file);
            queue.push(next);
          }
        }
      }
    }
    expect([...new Set(violations)].slice(0, 10)).toEqual([]);
  });
});
