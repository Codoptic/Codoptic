'use client';

import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Board, DesignElement, DesignOp } from '@/lib/codesign/types';
import type { Rect } from '../canvas/resize';
import { chartSpecOf } from './chart';
import { ChartGrid } from './ChartGrid';
import { gridSpot, GRID_WIDTH } from './gridSpot';
import { TableGrid } from './TableGrid';
import { tableGridOf } from './table';

/**
 * The grid for the one inserted element selected: a chart's numbers or a table's cells. On the Mac it is a popover beside the
 * element; on a phone it is a bottom sheet. It is laid over the canvas, so the canvas never moves or shrinks. Escape closes it.
 * Nothing shows for any other element.
 */
export function InsertEditor({ board, element, act, anchor, room, phone, onClose }: {
  board: Board;
  element: DesignElement;
  act: (ops: DesignOp[], label: string, merge?: string) => void;
  /** The element's box on the canvas, in screen pixels. */
  anchor: Rect;
  room: { w: number; h: number };
  phone: boolean;
  onClose: () => void;
}) {
  const chart = chartSpecOf(element);
  const grid = chart ? <ChartGrid board={board} element={element} act={act} /> : tableGridOf(element) ? <TableGrid board={board} element={element} act={act} /> : null;
  if (!grid) return null;
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };
  if (phone) {
    return (
      <div role="dialog" aria-label={chart ? 'Edit chart' : 'Edit table'} onKeyDown={onKeyDown} onPointerDown={(e) => e.stopPropagation()} className="absolute inset-x-0 bottom-0 z-30 max-h-[45%] overflow-y-auto rounded-t-lg border-t border-ink-800 bg-ink-900 p-3 shadow-lg">
        {grid}
      </div>
    );
  }
  const spot = gridSpot(anchor, room);
  return (
    <div role="dialog" aria-label={chart ? 'Edit chart' : 'Edit table'} onKeyDown={onKeyDown} onPointerDown={(e) => e.stopPropagation()} className="absolute z-30 max-h-[70%] overflow-y-auto rounded-md border border-ink-800 bg-ink-900 p-3 shadow-lg" style={{ left: spot.left, top: spot.top, width: GRID_WIDTH }}>
      {grid}
    </div>
  );
}
