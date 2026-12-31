'use client';

import type { PanelProps } from '@/components/codesign/editor/panels/types';
import { FindPanel } from './FindPanel';

/** The Find tab: find text, a colour or a font on every board, choose the matches, and replace them in one step. */
export function FindTab({ design, select, apply }: PanelProps) {
  return <FindPanel design={design} select={select} apply={apply} />;
}
