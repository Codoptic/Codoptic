'use client';

import type { PanelProps } from '@/components/codesign/editor/panels/types';
import { findElement } from '@/components/codesign/editor/elements';
import { LayersPanel } from './LayersPanel';

/** The Layers tab: the board's tree, following the canvas selection. The board is the one that holds the selection, if any. */
export function LayersTab({ design, board, selected, select, selectElements, apply }: PanelProps) {
  const owner = selected.length ? design.boards.find((b) => selected.some((id) => findElement(b.root, id))) : undefined;
  return (
    <LayersPanel
      design={design}
      boardId={owner?.id ?? board}
      selected={selected}
      select={select}
      selectElements={selectElements ?? ((b, ids) => select(b, ids[0] ?? null))}
      apply={apply}
    />
  );
}
