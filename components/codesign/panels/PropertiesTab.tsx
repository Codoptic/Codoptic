'use client';

import type { PanelProps } from '@/components/codesign/editor/panels/types';
import { findElement } from '@/components/codesign/editor/elements';
import { PropertiesPanel } from './PropertiesPanel';

/**
 * The Properties tab: the editor's selection, shown by the properties panel. The board is the one that holds the selected
 * elements, which is not always the board the editor has selected.
 */
export function PropertiesTab({ design, selected, apply, measured }: PanelProps) {
  const owner = selected.length ? design.boards.find((b) => selected.some((id) => findElement(b.root, id))) : undefined;
  const selection = owner ? { board: owner.id, ids: selected.filter((id) => findElement(owner.root, id)) } : null;
  return <PropertiesPanel design={design} designId={design.id} selection={selection} measured={measured} apply={apply} />;
}
