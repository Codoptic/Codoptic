import { describe, expect, it } from 'vitest';
import { checkDiagramDsl } from '@/lib/dsl/check';
import { compile } from '@/lib/dsl/compiler';
import { buildChangeGraph, MAX_DIAGRAM_NODES } from '../changeGraph';

const files = (entries: Record<string, string>) => new Map(Object.entries(entries));

describe('buildChangeGraph', () => {
  it('marks an added import link, keeps the file one step out, and puts it in the before and after views', () => {
    const result = buildChangeGraph({
      changes: [{ path: 'src/a.ts', beforeContent: 'export const a = 1;\n' }],
      afterFiles: files({
        'src/a.ts': "import { b } from './b';\nexport const a = b;\n",
        'src/b.ts': 'export const b = 2;\n',
        'src/c.ts': "import { a } from './a';\n",
      }),
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.counts).toEqual({ added: 0, removed: 0, changed: 1 });
    expect(result.nodes.map((n) => [n.path, n.status])).toEqual([
      ['src/a.ts', 'changed'],
      ['src/b.ts', 'unchanged'],
      ['src/c.ts', 'unchanged'],
    ]);
    expect(result.edges).toEqual([
      { from: 'src/a.ts', to: 'src/b.ts', status: 'added' },
      { from: 'src/c.ts', to: 'src/a.ts', status: 'kept' },
    ]);
    expect(result.dsl.after).toMatch(/\+ import added/);
    expect(result.dsl.before).not.toMatch(/\+ import added/);
    expect(result.dsl.before).toMatch(/src\/b\.ts/);
    expect(result.dsl.before).not.toMatch(/n1 > n2/);
    expect(result.dsl.both).toMatch(/~ a\.ts/);
    expect(checkDiagramDsl(result.dsl.both!).ok).toBe(true);
    // The existing compiler reads every node and link back, so the renderer gets the same picture.
    const compiled = compile(result.dsl.both!);
    expect(compiled.nodes).toHaveLength(3);
    expect(compiled.edges).toHaveLength(2);
  });

  it('shows a removed file and a removed link only in the before view', () => {
    const result = buildChangeGraph({
      changes: [
        { path: 'lib/old.ts', beforeContent: "import { x } from './x';\n", deleted: true },
        { path: 'lib/x.ts', beforeContent: 'export const x = 1;\n' },
      ],
      afterFiles: files({ 'lib/x.ts': 'export const x = 1;\n' }),
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.counts.removed).toBe(1);
    expect(result.edges).toEqual([{ from: 'lib/old.ts', to: 'lib/x.ts', status: 'removed' }]);
    expect(result.dsl.before).toMatch(/\u2212 old\.ts/);
    expect(result.dsl.before).toMatch(/\u2212 import removed/);
    expect(result.dsl.after).not.toMatch(/old\.ts/);
    expect(result.dsl.after).toMatch(/x\.ts/);
    expect(result.dsl.both).toMatch(/\u2212 import removed/);
  });

  it('returns no before picture for a run that only created files', () => {
    const result = buildChangeGraph({
      changes: [{ path: 'src/new.ts', beforeContent: '' }],
      afterFiles: files({ 'src/new.ts': 'export {};\n' }),
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.counts.added).toBe(1);
    expect(result.dsl.before).toBeNull();
    expect(result.dsl.after).toMatch(/\+ new\.ts/);
  });

  it('says so when the run changed no code files', () => {
    const result = buildChangeGraph({
      changes: [{ path: 'README.md', beforeContent: '# Old\n' }],
      afterFiles: files({ 'src/a.ts': 'export {};\n' }),
    });
    expect(result).toEqual({ status: 'empty', message: expect.stringMatching(/no code files/) });
  });

  it('refuses to draw more changed files than the limit and says what to do instead', () => {
    const changes = Array.from({ length: MAX_DIAGRAM_NODES + 1 }, (_, i) => ({ path: `src/f${i}.ts`, beforeContent: 'x' }));
    const afterFiles = files(Object.fromEntries(changes.map((c) => [c.path, 'export {};\n'])));
    const result = buildChangeGraph({ changes, afterFiles });
    expect(result).toMatchObject({ status: 'too_large', changedCount: MAX_DIAGRAM_NODES + 1, limit: MAX_DIAGRAM_NODES });
    if (result.status === 'too_large') expect(result.message).toMatch(/open the changed files/);
  });

  it('keeps the picture to the limit and counts the linked files it leaves out', () => {
    const imports = Array.from({ length: 35 }, (_, i) => `import './n${i}';`).join('\n');
    const afterFiles = files({ 'src/hub.ts': `${imports}\n`, ...Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`src/n${i}.ts`, 'export {};\n'])) });
    const result = buildChangeGraph({ changes: [{ path: 'src/hub.ts', beforeContent: 'export {};\n' }], afterFiles });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.nodes).toHaveLength(MAX_DIAGRAM_NODES);
    expect(result.droppedNeighbours).toBe(35 - (MAX_DIAGRAM_NODES - 1));
    expect(result.edges.every((e) => result.nodes.some((n) => n.path === e.to))).toBe(true);
  });

  it('draws nothing for a file that was changed and then put back', () => {
    const content = "export const a = 1;\n";
    expect(buildChangeGraph({ changes: [{ path: 'src/a.ts', beforeContent: content }], afterFiles: files({ 'src/a.ts': content }) }).status).toBe('empty');
  });

  it('groups files by folder and colours changed files, with a word as well as a colour', () => {
    const result = buildChangeGraph({
      changes: [{ path: 'lib/auth/session.ts', beforeContent: 'export const ttl = 1;\n' }],
      afterFiles: files({ 'lib/auth/session.ts': 'export {};\n' }),
    });
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(result.dsl.both).toMatch(/g1 \[label: "lib"/);
    expect(result.dsl.both).toMatch(/label: "~ session\.ts", source: "lib\/auth\/session\.ts"/);
    expect(result.dsl.both).toMatch(/color: amber/);
  });
});
