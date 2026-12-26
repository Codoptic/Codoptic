import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDiagramDsl, formatDiagramCheck } from '../check';
import { checkDiagramSources } from '@/lib/diagram-drift/sourceCheck';
import { compile } from '../compiler';
import { knownIconNames } from '@/lib/icons/registry';

const root = join(__dirname, '../../..');
const text = readFileSync(join(root, 'examples/codoptic-how-it-works.txt'), 'utf8');
/** renderElementLimit for a low-end device in lib/render/deviceCapacity.ts. */
const LOW_END_LIMIT = 450;
const COLOURS = [
  'orange', 'green', 'yellow', 'amber', 'coral', 'teal', 'slate', 'indigo', 'blue', 'purple', 'lime', 'sky', 'red', 'pink', 'gray',
];

describe('the default template "Codoptic"', () => {
  const diagram = compile(text);

  it('compiles with the real compiler and no diagnostics', () => {
    expect(diagram.diagnostics).toEqual([]);
    expect(diagram.meta.kind).toBe('flow');
  });

  it('breaks Codoptic down to its working parts, and still draws on the slowest machine the canvas supports', () => {
    expect(diagram.nodes.length).toBeGreaterThanOrEqual(150);
    expect(diagram.groups.length).toBeGreaterThanOrEqual(30);
    expect(diagram.nodes.length + diagram.groups.length + diagram.edges.length).toBeLessThanOrEqual(LOW_END_LIMIT);
  });

  // A model writing a diagram is held to smaller sizes; this one is written by hand, so only the canvas limits it.
  it('passes the check the diagram agent uses at the size the canvas allows, with no warnings', () => {
    const check = checkDiagramDsl(text, { maxEdges: LOW_END_LIMIT, maxElements: LOW_END_LIMIT });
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

  // Files without a line: a click opens the file, and moving code about inside it does not break the diagram.
  it('points every part of Codoptic at the file that does the job, each file once', () => {
    const outside = new Set(['People and Machines', 'Outside Codoptic']);
    const groupName = new Map(diagram.groups.map((group) => [group.id, group.name]));
    const missing = diagram.nodes
      .filter((node) => (node.source ? !statSync(join(root, node.source), { throwIfNoEntry: false })?.isFile() : !outside.has(groupName.get(node.parentId ?? '') ?? '')))
      .map((node) => `${node.name}: ${node.source ?? 'no source'}`);
    expect(missing).toEqual([]);
    const sources = diagram.nodes.flatMap((node) => node.source ?? []);
    expect(sources.filter((source, index) => sources.indexOf(source) !== index)).toEqual([]);
  });

  it('is first in the template list in the new-diagram menu source', () => {
    const loader = readFileSync(join(root, 'components/editor/ExampleLoader.tsx'), 'utf8');
    const first = loader.match(/export const DEFAULT_PROJECTS[^\n]*\n\s*\{ id: '([^']+)'/);
    expect(first?.[1]).toBe('default:how-codoptic-works');
    expect(loader).toMatch(/id: 'default:how-codoptic-works', label: 'Codoptic'/);
  });
});
