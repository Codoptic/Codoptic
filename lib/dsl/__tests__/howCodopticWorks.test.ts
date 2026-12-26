import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDiagramDsl, formatDiagramCheck } from '../check';
import { checkDiagramSources } from '@/lib/diagram-drift/sourceCheck';
import { compile } from '../compiler';
import { knownIconNames } from '@/lib/icons/registry';

const root = join(__dirname, '../../..');
const text = readFileSync(join(root, 'examples/codoptic-how-it-works.txt'), 'utf8');
const COLOURS = [
  'orange', 'green', 'yellow', 'amber', 'coral', 'teal', 'slate', 'indigo', 'blue', 'purple', 'lime', 'sky', 'red', 'pink', 'gray',
];

describe('the default template "How Codoptic works"', () => {
  const diagram = compile(text);

  it('compiles with the real compiler and no diagnostics', () => {
    expect(diagram.diagnostics).toEqual([]);
    expect(diagram.meta.kind).toBe('flow');
  });

  it('is a newcomer-sized diagram: about 15 boxes in layer groups', () => {
    expect(diagram.nodes.length).toBeGreaterThanOrEqual(13);
    expect(diagram.nodes.length).toBeLessThanOrEqual(17);
    expect(diagram.groups.length).toBe(4);
  });

  it('passes the same check the diagram agent uses, with no warnings', () => {
    const check = checkDiagramDsl(text);
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual([]);
    expect(formatDiagramCheck(check)).toMatch(/^OK:/);
    expect(check.ok).toBe(true);
  });

  it('has no source problems under the repository check the agent runs', async () => {
    expect(await checkDiagramSources(text, root)).toEqual([]);
  });

  it('names only icons and colours the editor knows', () => {
    const icons = new Set(knownIconNames());
    const colours = new Set(COLOURS);
    const badIcons: string[] = [];
    const badColours: string[] = [];
    for (const item of [...diagram.nodes, ...diagram.groups]) {
      if (item.icon && !icons.has(item.icon)) badIcons.push(`${item.name}: ${item.icon}`);
      if (item.color && !colours.has(item.color)) badColours.push(`${item.name}: ${item.color}`);
    }
    expect(badIcons).toEqual([]);
    expect(badColours).toEqual([]);
  });

  it('points every source at a file that exists, on a line that is a declaration', () => {
    const problems: string[] = [];
    const withSource = diagram.nodes.filter((node) => node.source);
    expect(withSource.length).toBeGreaterThanOrEqual(10);
    for (const node of withSource) {
      const [file, line] = node.source!.split(/:(?=\d+$)/);
      const path = join(root, file!);
      if (!existsSync(path) || !statSync(path).isFile()) {
        problems.push(`${node.name}: missing ${file}`);
        continue;
      }
      const lines = readFileSync(path, 'utf8').split('\n');
      const declared = lines[Number(line) - 1] ?? '';
      if (!/\b(export|function|class|const|def)\b/.test(declared)) {
        problems.push(`${node.name}: ${file}:${line} is not a declaration: ${declared.trim()}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('is first in the template list in the new-diagram menu source', () => {
    const loader = readFileSync(join(root, 'components/editor/ExampleLoader.tsx'), 'utf8');
    const first = loader.match(/export const DEFAULT_PROJECTS[^\n]*\n\s*\{ id: '([^']+)'/);
    expect(first?.[1]).toBe('default:how-codoptic-works');
  });
});
