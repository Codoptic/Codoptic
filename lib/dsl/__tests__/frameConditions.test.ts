import { describe, expect, it } from 'vitest';
import { compile } from '../compiler';
import { formatDiagram } from '../formatter';
import { openDiagramText } from '@/lib/import/openDiagram';

const source = 'diagram: sequence\nA\nB\nA > B: hi\nalt [valid]\n  B > A: ok\nelse [refused]\n  B > A: no\nend\nloop [every 5s]\n  A > B: ping\nend\n';

// QA pass 9: the documented `alt [valid]` became a node named `alt`, and the frame was lost.
const reformat = (text: string) => formatDiagram(compile(text));

describe('a sequence frame with a bracketed condition', () => {
  it('is a frame, adds no node, and survives formatting', () => {
    for (const text of [source, reformat(source)]) {
      const diagram = compile(text);
      expect(diagram.diagnostics).toEqual([]);
      expect(diagram.nodes.map((node) => node.name)).toEqual(['A', 'B']);
    }
    expect(reformat(source)).toContain('alt valid');
    expect(reformat(source)).toContain('else refused');
  });

  it('leaves a participant called loop with properties alone', () => {
    const diagram = compile('diagram: sequence\nloop [icon: server]\nA > loop: x\n');
    expect(diagram.nodes.map((node) => node.name)).toContain('loop');
  });
});

describe('a diagram whose first node is called graph', () => {
  it('opens as Codoptic, while a Mermaid header still opens as Mermaid', () => {
    expect(openDiagramText('graph DB [icon: database]\n', 'a.codoptic').kind).toBe('dsl');
    expect(openDiagramText('graph TD\n  A-->B\n', 'a.txt').kind).toBe('mermaid');
  });
});
