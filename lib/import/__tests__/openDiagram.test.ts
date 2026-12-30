import { describe, it, expect } from 'vitest';
import { compile } from '../../dsl/compiler';
import { MAX_OPEN_FILE_BYTES, nameFromFile, openDiagramText, OpenFileError } from '../openDiagram';
import { PROJECT_FORMAT, MAX_DSL_CHARS } from '../../state/projectSchema';

const validProject = {
  format: PROJECT_FORMAT,
  name: 'Shop',
  dsl: 'Web > API\n',
  overrides: { nodes: { Web: { x: 10, y: 20 } }, groups: {}, edges: {} },
  viewport: { x: 0, y: 0, scale: 1 },
  diagramType: 'architecture',
  savedAt: 1_700_000_000_000,
};

function errorOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return 'no error';
}

describe('openDiagramText: project files', () => {
  it('opens a valid project file and keeps its fields', () => {
    const opened = openDiagramText(JSON.stringify(validProject), 'shop.diagram.json');
    expect(opened.kind).toBe('project');
    if (opened.kind !== 'project') return;
    expect(opened.project.name).toBe('Shop');
    expect(opened.project.overrides.nodes.Web).toEqual({ x: 10, y: 20 });
  });

  it('round-trips a project: serialise, then open, gives the same data', () => {
    const text = JSON.stringify(validProject, null, 2);
    const opened = openDiagramText(text, 'x.json');
    expect(opened.kind === 'project' ? opened.project : null).toEqual(validProject);
  });

  it('reports malformed JSON with a plain message', () => {
    expect(errorOf(() => openDiagramText('{"format": ', 'bad.diagram.json'))).toMatch(/not valid JSON/);
  });

  it('names the wrong format it found', () => {
    const text = JSON.stringify({ ...validProject, format: 'other-v9' });
    expect(errorOf(() => openDiagramText(text, 'x.diagram.json'))).toContain('"other-v9"');
  });

  it('points at the field that fails validation', () => {
    const text = JSON.stringify({ ...validProject, viewport: { x: 0, y: 0, scale: -2 } });
    expect(errorOf(() => openDiagramText(text, 'x.diagram.json'))).toMatch(/"viewport\.scale"/);
  });

  it('rejects a project with an unknown diagram type', () => {
    const text = JSON.stringify({ ...validProject, diagramType: 'pie' });
    expect(errorOf(() => openDiagramText(text, 'x.diagram.json'))).toMatch(/diagramType/);
  });

  it('rejects a project with no name', () => {
    const text = JSON.stringify({ ...validProject, name: '   ' });
    expect(errorOf(() => openDiagramText(text, 'x.diagram.json'))).toContain('needs a name');
  });

  it('rejects a project whose diagram text is over the limit', () => {
    const text = JSON.stringify({ ...validProject, dsl: 'a'.repeat(MAX_DSL_CHARS + 1) });
    expect(errorOf(() => openDiagramText(text, 'x.diagram.json'))).toMatch(/1,000,000/);
  });

  it('rejects a JSON array or other non-project JSON', () => {
    expect(errorOf(() => openDiagramText('[1,2,3]', 'list.json'))).toMatch(/not a Codoptic project/);
  });

  it('accepts CRLF line endings in a project file', () => {
    const text = JSON.stringify(validProject, null, 2).replace(/\n/g, '\r\n');
    expect(openDiagramText(text, 'crlf.diagram.json').kind).toBe('project');
  });
});

describe('openDiagramText: plain DSL', () => {
  it('opens DSL text and normalises CRLF', () => {
    const opened = openDiagramText('A > B\r\nB > C\r\n', 'flow.txt');
    expect(opened).toMatchObject({ kind: 'dsl', dsl: 'A > B\nB > C\n' });
  });

  it('reports compiler errors as notices with their line', () => {
    const opened = openDiagramText('A > B\nA [unclosed\n', 'broken.diagram');
    expect(opened.kind).toBe('dsl');
    if (opened.kind !== 'dsl') return;
    expect(opened.notices.length).toBeGreaterThan(0);
    expect(opened.notices.every((n) => typeof n.line === 'number')).toBe(true);
  });

  it('keeps unicode labels in DSL text', () => {
    const dsl = 'Café [label: "日本語, テスト"]\n';
    const opened = openDiagramText(dsl, 'unicode.txt');
    expect(opened.kind === 'dsl' ? compile(opened.dsl).nodes[0]?.label : null).toBe('日本語, テスト');
  });
});

describe('openDiagramText: Mermaid', () => {
  it('opens a .mmd file and converts it to DSL that compiles', () => {
    const opened = openDiagramText('flowchart LR\nA --> B\n', 'flow.mmd');
    expect(opened.kind).toBe('mermaid');
    if (opened.kind !== 'mermaid') return;
    expect(opened.diagramKind).toBe('flowchart');
    expect(compile(opened.dsl).edges).toHaveLength(1);
    expect(opened.notices.some((n) => n.message.includes('LR layout direction'))).toBe(true);
  });

  it('detects an unnamed file whose first line is a Mermaid header', () => {
    const opened = openDiagramText('sequenceDiagram\nA->>B: hi', 'untitled.txt');
    expect(opened.kind).toBe('mermaid');
  });

  it('opens the first mermaid block in a Markdown file and offsets line numbers to the file', () => {
    const md = '# Notes\n\nSome text.\n\n```mermaid\nflowchart TD\nA --> B\nclassDef x fill:#fff\n```\n\n```mermaid\nflowchart TD\nC --> D\n```\n';
    const opened = openDiagramText(md, 'notes.md');
    expect(opened.kind).toBe('mermaid');
    if (opened.kind !== 'mermaid') return;
    // The classDef is line 3 of the block; the block's fence is file line 5.
    expect(opened.notices.find((n) => n.message.includes('classDef'))?.line).toBe(8);
    expect(opened.notices.some((n) => n.message.includes('Only the first of 2 Mermaid blocks'))).toBe(true);
    expect(opened.dsl).not.toContain('C > D');
  });

  it('says so when a Markdown file has no Mermaid block', () => {
    expect(errorOf(() => openDiagramText('# Just text\n', 'readme.md'))).toMatch(/No Mermaid block/);
  });

  it('says a Mermaid diagram type is not supported', () => {
    expect(errorOf(() => openDiagramText('gantt\ntitle Plan', 'plan.mmd'))).toMatch(/"gantt" is not supported/);
  });

  it('handles CRLF inside a Markdown block', () => {
    const md = '```mermaid\r\nflowchart TD\r\nA --> B\r\n```\r\n';
    expect(openDiagramText(md, 'crlf.md').kind).toBe('mermaid');
  });
});

describe('openDiagramText: empty and large files', () => {
  it('refuses an empty file', () => {
    expect(errorOf(() => openDiagramText('  \n\n', 'empty.txt'))).toBe('The file is empty.');
    expect(errorOf(() => openDiagramText('', 'empty.diagram.json'))).toBe('The file is empty.');
  });

  it('refuses a file over the size cap, counting bytes not characters', () => {
    const big = 'A'.repeat(MAX_OPEN_FILE_BYTES + 1);
    expect(errorOf(() => openDiagramText(big, 'big.txt'))).toMatch(/larger than 2 MB/);
  });

  it('gives the same clear message for an unsupported Mermaid kind in a file that is not named as Mermaid', () => {
    const pie = 'pie title Pets\n"Dogs" : 386\n"Cats" : 85';
    for (const [text, name] of [[pie, 'pets.txt'], [pie, 'pets'], ['```mermaid\npie title Pets\n```', 'notes.md']] as const) {
      const message = errorOf(() => openDiagramText(text, name));
      expect(message).toContain('"pie" is not supported yet');
      expect(message).toContain('flowchart, graph and sequenceDiagram');
      expect(message).toContain('draw it in the editor');
    }
  });

  it('throws an OpenFileError type for user-facing problems', () => {
    expect(() => openDiagramText('', 'empty.txt')).toThrow(OpenFileError);
  });
});

describe('nameFromFile', () => {
  it('drops the diagram and format extensions', () => {
    expect(nameFromFile('shop.diagram.json')).toBe('shop');
    expect(nameFromFile('flow.mmd')).toBe('flow');
    expect(nameFromFile('Notes.md')).toBe('Notes');
    expect(nameFromFile('.diagram.json')).toBe('Imported diagram');
  });
});
