'use client';

import type { ReactNode } from 'react';
import { useDiagramStore } from '@/lib/state/store';
import { NodeInspector } from './NodeInspector';
import { GroupInspector } from './GroupInspector';
import { EdgeInspector } from './EdgeInspector';

export function InspectorPanel() {
  const selection = useDiagramStore((s) => s.selection);
  const diagram = useDiagramStore((s) => s.diagram);

  if (!selection.id || !diagram) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[13px] leading-6 text-ink-400">
        <p className="font-medium text-ink-200">Nothing selected</p>
        <p>Click a box, a group or a line on the canvas to see its properties here. Click empty space to clear.</p>
      </div>
    );
  }

  if (selection.kind === 'node') {
    const node = diagram.nodes.find((n) => n.id === selection.id);
    if (node) return <InspectorShell><NodeInspector node={node} /></InspectorShell>;
  }
  if (selection.kind === 'group') {
    const group = diagram.groups.find((g) => g.id === selection.id);
    if (group) return <InspectorShell><GroupInspector group={group} /></InspectorShell>;
  }
  if (selection.kind === 'edge') {
    const edge = diagram.edges.find((e) => e.id === selection.id);
    if (edge) return <InspectorShell><EdgeInspector edge={edge} /></InspectorShell>;
  }

  return null;
}

function InspectorShell({ children }: { children: ReactNode }) {
  return <div className="h-full overflow-y-auto">{children}</div>;
}
