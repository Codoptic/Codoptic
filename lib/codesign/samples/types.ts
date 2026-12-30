/** A hand-written sample: the HTML a good model would write for each board, plus the look it uses. */
import type { BoardKind } from '../types';

export interface SampleBoard {
  name: string;
  kind: BoardKind;
  w: number;
  h: number;
  fluid?: boolean;
  html: string;
}

export interface SampleDesign {
  id: string;
  title: string;
  /** The name of one of STARTING_LOOKS in agent/guidance.ts. */
  look: string;
  boards: SampleBoard[];
}
