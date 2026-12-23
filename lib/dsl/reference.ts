import { knownIconNames } from '@/lib/icons/registry';

/** The Codoptic diagram language, for anything that asks a model to write it: the diagram agent and the MCP server. */
export function dslReference(): string[] {
  return [
    'DSL:',
    '- A node is one line: `Name [icon: server, color: blue, note: "short note"]`. Properties are optional.',
    '- A group: `Name [color: indigo, icon: layers] {` then nodes and groups inside, then `}`.',
    '- An edge: `Source > Target: label`, with spaces around the operator. Operators: `>` forward, `<` backward, `<>` both, `--` loose or optional, `=>` main path.',
    '- A node that stands for one file, or for one declaration in a file, carries its source: `Auth Service [source: "lib/auth/session.ts:42"]`. The path is relative to the repository root and the line is the line of its main declaration. Only write a path you have read, and check it with compile_diagram: a path that is not in the repository is reported as an error.',
    '- Names are unique across the whole diagram and are what edges refer to. Put a name or value that holds `[ ] { } : ,` in double quotes: `[note: "reads orders, writes totals"]`.',
    `- Colours: orange, green, yellow, amber, coral, teal, slate, indigo, blue, purple, lime, sky, red, pink, gray.`,
    '- Shapes: Name [shape: cylinder] for a database, actor for a person, queue, document, cloud, diamond for a decision, hexagon, circle, rounded; the default rect needs no shape. An unknown shape is an error.',
    '- Class box: Name [shape: class, field: "- id: int", method: "+ save(): void"], one field: or method: per member, in order. Relation edges: Dog > Animal [relation: inheritance], also implementation, composition, aggregation, dependency.',
    '- Sequence diagram: the first line is diagram: sequence. Messages are edges in the order written: A > B: call, A => B: async, A -- B: result (B replies to A), A > A: self step. Notes: note over A, B: text. Frames: alt [condition], else, loop [every 5s], opt, each closed by end.',
    `- Icons: ${knownIconNames().join(', ')}.`,
  ];
}
