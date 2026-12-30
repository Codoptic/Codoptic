import { describe, it, expect } from 'vitest';
import { compile } from '../../dsl/compiler';
import { convertMermaid, dslName, dslQuote, labelText, MermaidImportError, splitStatements } from '../mermaid';

const errorOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return 'no error';
};

/** The converted DSL must pass the app's own compiler: no error diagnostics. */
function errorsOf(dsl: string): string[] {
  return compile(dsl)
    .diagnostics.filter((d) => d.severity === 'error')
    .map((d) => `${d.line}: ${d.message}`);
}

describe('convertMermaid: flowchart', () => {
  it('converts a basic top-down flowchart into DSL nodes and edges', () => {
    const result = convertMermaid('flowchart TD\n  A[Start] --> B{Is it ok?}\n  B -->|yes| C(Done)\n  B -.-> D\n');
    expect(result.diagramKind).toBe('flowchart');
    expect(result.dsl).toContain('A [label: "Start"]');
    expect(result.dsl).toContain('B [label: "Is it ok?"]');
    expect(result.dsl).toContain('A > B');
    expect(result.dsl).toContain('B > C: "yes"');
    expect(result.dsl).toContain('B > D [style: dashed]');
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('reports the shapes it draws as boxes, by line', () => {
    const result = convertMermaid('graph LR\nA[Start] --> B{Choice}\n');
    const shapeIssues = result.issues.filter((i) => i.message.includes('shape'));
    expect(shapeIssues).toHaveLength(1);
    expect(shapeIssues[0]).toMatchObject({ line: 2, kind: 'approximated' });
    expect(shapeIssues[0]!.message).toContain('diamond');
    expect(result.issues.some((i) => i.message.includes('The LR layout direction'))).toBe(true);
  });

  it('chains edges and fans out with &', () => {
    const result = convertMermaid('flowchart LR\n  A & B --> C --> D');
    expect(result.dsl).toContain('A > C');
    expect(result.dsl).toContain('B > C');
    expect(result.dsl).toContain('C > D');
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('maps thick, bidirectional and line-only edges', () => {
    const result = convertMermaid('flowchart TD\nA ==> B\nB <--> C\nC --- D\nD -- note --> E\nE === F');
    expect(result.dsl).toContain('A => B');
    expect(result.dsl).toContain('B <> C');
    expect(result.dsl).toContain('C -- D');
    expect(result.dsl).toContain('D > E: "note"');
    expect(result.dsl).toContain('E -- F [style: thick]');
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('turns subgraphs into groups, with nested groups and direction', () => {
    const src = 'flowchart TD\nsubgraph back [Back end]\n  direction LR\n  api --> db\n  subgraph inner\n    cache\n  end\nend\nweb --> api';
    const result = convertMermaid(src);
    expect(result.dsl).toContain('back [label: "Back end", direction: RIGHT] {');
    expect(result.dsl).toContain('inner {');
    expect(result.dsl).toContain('web > api');
    const compiled = compile(result.dsl);
    expect(compiled.groups.map((g) => g.name).sort()).toEqual(['back', 'inner']);
    expect(compiled.nodes.find((n) => n.name === 'api')?.parentId).toBe(compiled.groups.find((g) => g.name === 'back')?.id);
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('renames a subgraph that shares its name with a node, and says so', () => {
    const result = convertMermaid('flowchart TD\nAPI --> x\nsubgraph API\n  y\nend');
    expect(result.dsl).toContain('API (group) {');
    const compiled = compile(result.dsl);
    expect(compiled.groups.map((g) => g.name)).toEqual(['API (group)']);
    expect(compiled.nodes.map((n) => n.name).sort()).toEqual(['API', 'x', 'y']);
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('reports styling, links and classes by line and leaves them out', () => {
    const src = 'flowchart TD\nA --> B\nclassDef hot fill:#f00\nclass A hot\nstyle B fill:#0f0\nclick A "https://example.com"\nC:::hot --> D';
    const result = convertMermaid(src);
    const lines = result.issues.filter((i) => i.kind === 'unsupported').map((i) => i.line);
    expect(lines).toEqual([3, 4, 5, 6, 7]);
    expect(result.dsl).toContain('A > B');
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('keeps unicode labels and quotes labels that hold commas, colons and quotes', () => {
    // Mermaid writes a quote inside a label as #quot;
    const src = 'flowchart TD\n  A["Café, naïve: #quot;quoted#quot; 日本"] --> B["Users, admins"]\n  C -->|"a, b: c"| D';
    const result = convertMermaid(src);
    expect(result.dsl).toContain('label: "Café, naïve: \\"quoted\\" 日本"');
    expect(result.dsl).toContain('label: "Users, admins"');
    expect(result.dsl).toContain('C > D: "a, b: c"');
    const compiled = compile(result.dsl);
    expect(compiled.nodes.find((n) => n.name === 'A')?.label).toBe('Café, naïve: "quoted" 日本');
    expect(compiled.edges.find((e) => e.label === 'a, b: c')).toBeTruthy();
    expect(errorsOf(result.dsl)).toEqual([]);
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('turns <br> into a line break in a label', () => {
    const result = convertMermaid('flowchart TD\nA[First<br/>Second] --> B');
    expect(result.dsl).toContain('label: "First\\nSecond"');
    expect(compile(result.dsl).nodes.find((n) => n.name === 'A')?.label).toBe('First\nSecond');
  });

  it('leaves out a line it cannot read and reports it by line number', () => {
    const src = 'flowchart TD\nA --> B\nA --> \nC --> D\nE[unclosed --> F';
    const result = convertMermaid(src);
    const unread = result.issues.filter((i) => i.message.includes('could not read'));
    expect(unread.map((i) => i.line)).toEqual([3, 5]);
    expect(result.dsl).toContain('C > D');
    expect(result.dsl).not.toContain('E');
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('keeps comments out of the output without a note', () => {
    const result = convertMermaid('flowchart TD\n%% a note for people\nA --> B');
    expect(result.dsl).not.toContain('a note for people');
    expect(result.issues).toEqual([]);
  });

  it('reads the front matter title as not imported', () => {
    const result = convertMermaid('---\ntitle: Shop\n---\nflowchart TD\nA --> B');
    expect(result.issues.some((i) => i.line === 2 && i.message.includes('front matter title'))).toBe(true);
    expect(result.dsl).toContain('A > B');
  });

  it('handles CRLF line endings the same as LF', () => {
    const lf = convertMermaid('flowchart TD\nA --> B\nB --> C');
    const crlf = convertMermaid('flowchart TD\r\nA --> B\r\nB --> C\r\n');
    expect(crlf.dsl).toBe(lf.dsl);
    expect(crlf.issues).toEqual(lf.issues);
  });

  it('gives an error for a diagram type it does not support', () => {
    expect(() => convertMermaid('pie title Pets\n"Dogs" : 386')).toThrow(MermaidImportError);
    expect(() => convertMermaid('pie title Pets')).toThrow(/"pie" is not supported/);
  });

  it('says what can be imported and what to do instead, when the diagram type is not supported', () => {
    const message = errorOf(() => convertMermaid('classDiagram\nA <|-- B'));
    expect(message).toBe('The Mermaid diagram type "classDiagram" is not supported yet. You can import flowchart, graph and sequenceDiagram. To use this one, draw it in the editor, or redraw it as one of those and import that.');
  });

  it('gives an error for empty input and for a header with nothing to draw', () => {
    expect(() => convertMermaid('')).toThrow(/No Mermaid diagram/);
    expect(() => convertMermaid('flowchart TD\n%% nothing here')).toThrow(/no nodes/);
  });

  it('reports a subgraph that is never closed and keeps its contents', () => {
    const result = convertMermaid('graph TB\nsubgraph open\nA --> B');
    expect(result.issues.some((i) => i.message.includes('not closed'))).toBe(true);
    expect(errorsOf(result.dsl)).toEqual([]);
  });

  it('keeps names that are not plain text as quoted DSL names', () => {
    const result = convertMermaid('flowchart TD\n"Web app" --> "x--y"');
    expect(result.dsl).toContain('"x--y"');
    const compiled = compile(result.dsl);
    expect(compiled.nodes.map((n) => n.name).sort()).toEqual(['Web app', 'x--y']);
    expect(errorsOf(result.dsl)).toEqual([]);
  });
});

describe('convertMermaid: sequence diagram', () => {
  /** Message kinds, in order, as the native sequence model holds them. */
  const messageKinds = (dsl: string) => {
    const model = compile(dsl).sequence;
    return (model?.items ?? []).flatMap((item) => (item.type === 'message' ? [`${item.from}>${item.to}:${item.kind}`.toLowerCase()] : []));
  };

  it('emits the native sequence form: participants in order, then each message as written', () => {
    const src = 'sequenceDiagram\n  participant A as Alice\n  actor B\n  A->>B: Hello, world\n  B-->>A: Hi: back';
    const result = convertMermaid(src);
    expect(result.diagramKind).toBe('sequence');
    expect(result.dsl).toContain('diagram: sequence');
    expect(result.dsl).toContain('A [label: "Alice", shape: participant]');
    expect(result.dsl).toContain('B [shape: actor]');
    expect(result.dsl).toContain('A > B: "Hello, world"');
    // A reply is written from the right-hand name back to the left, as the native form reads it.
    expect(result.dsl).toContain('A -- B: "Hi: back"');
    expect(errorsOf(result.dsl)).toEqual([]);
    expect(messageKinds(result.dsl)).toEqual(['a>b:sync', 'b>a:reply']);
  });

  it('keeps every message in order and draws notes and frames, with no line left out', () => {
    const src = 'sequenceDiagram\nA->>B: first\nNote over A,B: think\nloop every minute\n  A->>B: second\nend';
    const result = convertMermaid(src);
    expect(result.issues.filter((i) => i.kind === 'unsupported')).toEqual([]);
    expect(result.dsl).toContain('note over A, B: think');
    expect(result.dsl).toContain('loop [every minute]');
    expect(errorsOf(result.dsl)).toEqual([]);
    expect(messageKinds(result.dsl)).toEqual(['a>b:sync', 'a>b:sync']);
  });

  it('draws the arrow kinds the native form holds: call, async, reply and self call', () => {
    const src = 'sequenceDiagram\nA->>B: call\nA-)B: async\nB-->>A: reply\nA->>A: self';
    const result = convertMermaid(src);
    expect(errorsOf(result.dsl)).toEqual([]);
    expect(messageKinds(result.dsl)).toEqual(['a>b:sync', 'a>b:async', 'b>a:reply', 'a>a:self']);
  });

  it('writes the note sides and the else of an alt', () => {
    const src = 'sequenceDiagram\nparticipant A\nparticipant B\nalt valid\n  A->>B: ok\nelse expired\n  A->>B: retry\nend\nNote left of A: left\nNote right of B: right';
    const result = convertMermaid(src);
    expect(result.dsl).toContain('alt [valid]');
    expect(result.dsl).toContain('else [expired]');
    expect(result.dsl).toContain('note left of A: left');
    expect(result.dsl).toContain('note right of B: right');
    expect(errorsOf(result.dsl)).toEqual([]);
    const items = (compile(result.dsl).sequence?.items ?? []).map((item) => item.type);
    expect(items).toEqual(['frame-start', 'message', 'frame-else', 'message', 'frame-end', 'note', 'note']);
  });

  it('warns about what has no equal, and keeps the messages inside boxes and rects', () => {
    const src = 'sequenceDiagram\nautonumber\nparticipant A\nparticipant B\nrect rgb(0,0,0)\nA->>+B: inside\nactivate B\nB-->>-A: back\nend\nbox Blue Group\nA->>B: boxed\nend';
    const result = convertMermaid(src);
    expect(errorsOf(result.dsl)).toEqual([]);
    expect(messageKinds(result.dsl)).toEqual(['a>b:sync', 'b>a:reply', 'a>b:sync']);
    const warnings = result.issues.map((i) => i.message).join('\n');
    expect(warnings).toContain('"autonumber" has no equal');
    expect(warnings).toContain('"rect" is not drawn');
    expect(warnings).toContain('"box" is not drawn');
    expect(warnings).toContain('activation marks');
    expect(warnings).toContain('"activate" is not written');
  });

  it('keeps all eight participants and every message of a busy diagram', () => {
    const names = ['Browser', 'Gateway', 'Auth', 'Users', 'Orders', 'Payments', 'Queue', 'Store'];
    const lines = ['sequenceDiagram', ...names.map((n) => `participant ${n} as ${n} service`)];
    for (let i = 0; i < names.length - 1; i++) lines.push(`${names[i]}->>${names[i + 1]}: step ${i + 1}, with a long label that keeps going`);
    const result = convertMermaid(lines.join('\n'));
    expect(errorsOf(result.dsl)).toEqual([]);
    expect(compile(result.dsl).sequence?.participants).toHaveLength(8);
    expect(messageKinds(result.dsl)).toHaveLength(names.length - 1);
  });

  it('gives an error for an empty sequence diagram', () => {
    expect(() => convertMermaid('sequenceDiagram\n%% nothing')).toThrow(/no participants/);
  });
});

describe('mermaid helpers', () => {
  it('quotes DSL text the way the lexer reads it back', () => {
    const value = 'a "b" \\ c\nd';
    const dsl = `X [label: ${dslQuote(value)}]`;
    expect(compile(dsl).nodes[0]?.label).toBe(value);
  });

  it('writes plain names bare and quotes the rest', () => {
    expect(dslName('Auth service')).toBe('Auth service');
    expect(dslName('a--b')).toBe('"a--b"');
    expect(dslName('1st')).toBe('1st');
    expect(dslName('-x')).toBe('"-x"');
  });

  it('splits statements on semicolons outside quotes and brackets', () => {
    expect(splitStatements('A --> B; C["x;y"] --> D')).toEqual(['A --> B', ' C["x;y"] --> D']);
  });

  it('cleans Mermaid label text', () => {
    expect(labelText('"Hi<br>there #quot;x#quot;"')).toBe('Hi\nthere "x"');
  });
});
