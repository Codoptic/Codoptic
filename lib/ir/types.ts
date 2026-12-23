/**
 * Intermediate Representation for Codoptic diagrams.
 * The DSL parser → AST → compiler produces a Diagram which is the
 * single shape consumed by layout, renderer, exporter, and the AI pipeline.
 */

export type ColorName =
  | 'orange'
  | 'green'
  | 'yellow'
  | 'amber'
  | 'coral'
  | 'teal'
  | 'cyan'
  | 'mint'
  | 'emerald'
  | 'slate'
  | 'zinc'
  | 'stone'
  | 'neutral'
  | 'white'
  | 'indigo'
  | 'blue'
  | 'purple'
  | 'violet'
  | 'fuchsia'
  | 'lime'
  | 'sky'
  | 'red'
  | 'rose'
  | 'pink'
  | 'gray';

export type DiagramKind = 'flow' | 'sequence' | 'class' | 'deployment' | 'data-flow';

/**
 * Node outlines. `rect` is the default. `class` is a UML class box with name, field and method compartments; `participant`
 * is accepted for older sources and drawn as a rectangle. `rectangle` in the DSL is read as `rect`.
 */
export const NODE_SHAPES = [
  'rect',
  'rounded',
  'cylinder',
  'actor',
  'queue',
  'document',
  'cloud',
  'diamond',
  'hexagon',
  'circle',
  'class',
  'participant',
] as const;
export type NodeShape = (typeof NODE_SHAPES)[number];

export const EDGE_RELATIONS = ['inheritance', 'implementation', 'composition', 'aggregation', 'dependency'] as const;
export type EdgeRelation = (typeof EDGE_RELATIONS)[number];

export type EdgeKind = 'fwd' | 'bwd' | 'bi' | 'dashed' | 'thick';

/** One item of a sequence diagram, in the order it is written. */
export type SequenceItem =
  | { type: 'message'; edgeId: string; from: string; to: string; kind: 'sync' | 'async' | 'reply' | 'self'; label: string | null }
  | { type: 'note'; over: string[]; side: 'over' | 'left' | 'right'; text: string }
  | { type: 'frame-start'; keyword: string; label: string }
  | { type: 'frame-else'; label: string }
  | { type: 'frame-end' };

export interface SequenceModel {
  /** Participant node ids, in declaration order: the columns, left to right. */
  participants: string[];
  items: SequenceItem[];
}

export interface Point {
  x: number;
  y: number;
}

export interface Diagnostic {
  message: string;
  line: number;
  column: number;
  length?: number;
  severity: 'error' | 'warning' | 'info';
}

export interface Meta {
  kind: DiagramKind;
  title?: string;
  source: string;
  generatedAt?: number;
}

export interface IRGroup {
  id: string;
  name: string;
  parentId: string | null;
  color: ColorName | null;
  icon: string | null;
  label: string | null;
  collapsed: boolean;
  direction: 'DOWN' | 'RIGHT' | 'UP' | 'LEFT' | null;
  padding: number;
  children: string[]; // child ids (nodes + groups)
  note: string | null;
}

export interface IRNode {
  id: string;
  name: string;
  parentId: string | null;
  color: ColorName | null;
  icon: string | null;
  label: string | null;
  width: number | null;
  height: number | null;
  shape: NodeShape | null;
  note: string | null;
  /** Repository file and optional line this node stands for, as `path:line` (see lib/dsl/sourceRef.ts). */
  source?: string | null;
  /** Class-diagram extension */
  fields?: string[];
  methods?: string[];
}

export interface IREdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label: string | null;
  color: ColorName | null;
  style: 'solid' | 'dashed' | 'thick' | null;
  /** UML end style, set with `relation:` on an edge. Absent for plain edges. */
  relation?: EdgeRelation;
}

export interface Diagram {
  meta: Meta;
  groups: IRGroup[];
  nodes: IRNode[];
  edges: IREdge[];
  /** Top-level (root) child ids, in source order */
  roots: string[];
  diagnostics: Diagnostic[];
  /** Present only for a sequence diagram (`diagram: sequence` on the first line). */
  sequence?: SequenceModel;
}

export const COLOR_NAMES: ColorName[] = [
  'orange',
  'green',
  'yellow',
  'amber',
  'coral',
  'teal',
  'cyan',
  'mint',
  'emerald',
  'slate',
  'zinc',
  'stone',
  'neutral',
  'white',
  'indigo',
  'blue',
  'purple',
  'violet',
  'fuchsia',
  'lime',
  'sky',
  'red',
  'rose',
  'pink',
  'gray',
];

export function isColorName(value: unknown): value is ColorName {
  return typeof value === 'string' && (COLOR_NAMES as string[]).includes(value);
}
