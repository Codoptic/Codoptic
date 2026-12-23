import type { Token } from './lexer';

export interface SrcSpan {
  line: number;
  col: number;
  length: number;
}

export type PropValue = string | number | boolean;

export interface PropList {
  span: SrcSpan;
  /** Preserved in source order */
  entries: Array<{ key: string; value: PropValue; span: SrcSpan }>;
}

export interface NodeDecl {
  type: 'node';
  name: string;
  nameSpan: SrcSpan;
  props: PropList | null;
}

export interface GroupDecl {
  type: 'group';
  name: string;
  nameSpan: SrcSpan;
  props: PropList | null;
  body: Statement[];
}

export interface EdgeDecl {
  type: 'edge';
  source: string;
  target: string;
  sourceSpan: SrcSpan;
  targetSpan: SrcSpan;
  op: '>' | '<' | '<>' | '--' | '=>';
  opSpan: SrcSpan;
  label: string | null;
  props: PropList | null;
}

export interface CommentNode {
  type: 'comment';
  text: string;
  span: SrcSpan;
}

/** Sequence diagrams only: `note over A, B: text`, `note left of A: text` or `note right of A: text`. */
export interface NoteDecl {
  type: 'note';
  side: 'over' | 'left' | 'right';
  over: string[];
  overSpans: SrcSpan[];
  text: string | null;
  span: SrcSpan;
}

/** Sequence diagrams only: the opening line of a frame such as `alt [cond]`, `opt`, `loop Retry`. */
export interface FrameDecl {
  type: 'frame';
  keyword: string;
  label: string;
  span: SrcSpan;
}

/** Sequence diagrams only: `else` inside an alt frame. */
export interface FrameElseDecl {
  type: 'else';
  label: string;
  span: SrcSpan;
}

/** Sequence diagrams only: `end` closing a frame. */
export interface FrameEndDecl {
  type: 'end';
  span: SrcSpan;
}

export type Statement =
  | NodeDecl
  | GroupDecl
  | EdgeDecl
  | CommentNode
  | NoteDecl
  | FrameDecl
  | FrameElseDecl
  | FrameEndDecl;

export interface Program {
  statements: Statement[];
  /** Set by a `diagram: sequence` line before the first statement. */
  kind?: 'sequence';
}

export function spanOf(t: Token): SrcSpan {
  return { line: t.line, col: t.col, length: t.length };
}
