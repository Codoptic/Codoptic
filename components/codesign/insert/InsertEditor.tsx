'use client';

import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import { chartSpecOf } from './chart';
import { ChartGrid } from './ChartGrid';

/** The grid for the one inserted element selected: a chart's numbers. Nothing for any other element. */
export function InsertEditor({ board, element, act }: { board: Board; element: DesignElement; act: (ops: DesignOp[], label: string, merge?: string) => void }) {
  if (chartSpecOf(element)) return <ChartGrid board={board} element={element} act={act} />;
  return null;
}
