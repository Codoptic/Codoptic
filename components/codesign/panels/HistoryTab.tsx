'use client';

import type { PanelProps } from '@/components/codesign/editor/panels/types';
import { HistoryPanel } from './HistoryPanel';

/** The History tab: every change in plain words, looking back without changing anything, and going back as a new step. */
export function HistoryTab({ design, board, apply }: PanelProps) {
  return <HistoryPanel design={design} boardId={board} apply={apply} />;
}
