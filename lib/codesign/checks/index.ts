/**
 * Quality checks for a design: pure functions over the design and the boxes measured in the preview. Faults should block
 * "done"; advice is shown but never blocks. One rule per `Finding.rule`, each in the module that groups it.
 */
import type { BoardBoxes, Design, Finding } from '../types';
import { buildCtx, type Ctx } from './context';
import { clipped, overflow, outside, overlap, wordSplit } from './geometry';
import { contrast, font, smallText } from './text';
import { smallTarget } from './targets';
import { empty, image, link, placeholder, strayValue } from './content';
import { edge } from './edge';
import { composition, covered, emptyPage, footerName, spacing } from './layout';

export { minTextPx } from './text';
export { overlapShare } from './geometry';
export { contrastRatio, parseColour, toHex } from './colour';
export { MIN_TARGET_PX } from './targets';

export const RULES: Array<{ rule: Finding['rule']; run: (ctx: Ctx) => Finding[] }> = [
  { rule: 'overflow', run: overflow },
  { rule: 'clipped', run: clipped },
  { rule: 'outside', run: outside },
  { rule: 'overlap', run: overlap },
  { rule: 'contrast', run: contrast },
  { rule: 'small-text', run: smallText },
  { rule: 'small-target', run: smallTarget },
  { rule: 'placeholder', run: placeholder },
  { rule: 'stray-value', run: strayValue },
  { rule: 'empty', run: empty },
  { rule: 'font', run: font },
  { rule: 'image', run: image },
  { rule: 'link', run: link },
  { rule: 'composition', run: composition },
  { rule: 'empty-page', run: emptyPage },
  { rule: 'spacing', run: spacing },
  { rule: 'footer-name', run: footerName },
  { rule: 'covered', run: covered },
  { rule: 'edge', run: edge },
  { rule: 'word-split', run: wordSplit },
];

export interface CheckInput {
  design: Design;
  /** One entry per board that was drawn in the preview. A board not measured gets only the box-free rules. */
  measured: BoardBoxes[];
  /** Per board: which elements the browser drew on top of each text element. From the look step's hit test. */
  covers?: Record<string, Record<string, string[]>>;
}

/** Every finding, faults first, then advice; in the order the rules run inside each level. */
export function checkDesign(input: CheckInput): Finding[] {
  const ctx = buildCtx(input.design, input.measured, input.covers);
  const findings = RULES.flatMap((r) => r.run(ctx));
  return [...findings.filter((f) => f.level === 'fault'), ...findings.filter((f) => f.level === 'advice')];
}

/** True when no fault is left. Advice never blocks. */
export function passes(findings: Finding[]): boolean {
  return !findings.some((f) => f.level === 'fault');
}
