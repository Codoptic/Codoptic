'use client';

import { Spline } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { flushDraftSave, useDiagramStore } from '@/lib/state/store';
import type { IREdge } from '@/lib/ir/types';
import { InspectorHeader } from './fields';

export function EdgeInspector({ edge }: { edge: IREdge }) {
  const diagram = useDiagramStore((s) => s.diagram);
  const setOverride = useDiagramStore((s) => s.setOverride);
  const overrides = useDiagramStore((s) => s.overrides);

  const sourceName = diagram?.nodes.find((n) => n.id === edge.source)?.name ?? diagram?.groups.find((g) => g.id === edge.source)?.name ?? edge.source;
  const targetName = diagram?.nodes.find((n) => n.id === edge.target)?.name ?? diagram?.groups.find((g) => g.id === edge.target)?.name ?? edge.target;

  const hasOverride = !!overrides.edges[edge.id]?.bends?.length;

  return (
    <div className="space-y-4 p-4 text-[13px]">
      <InspectorHeader kind={KIND[edge.kind]}>
        {sourceName} <span className="text-accent">{edgeSymbol(edge.kind)}</span> {targetName}
      </InspectorHeader>
      {edge.label && <p className="text-ink-100">{edge.label}</p>}
      {hasOverride && (
        <IconButton
          icon={Spline}
          label="Straighten"
          tip="Straighten"
          tone="change"
          onClick={() => {
            setOverride('edges', edge.id, { bends: [] });
            void flushDraftSave();
          }}
        />
      )}
      <p className="text-ink-400">To connect it elsewhere, change its line in the code.</p>
    </div>
  );
}

const KIND: Record<IREdge['kind'], string> = { fwd: 'Arrow', bwd: 'Arrow back', bi: 'Two-way arrow', dashed: 'Dashed arrow', thick: 'Thick arrow' };

function edgeSymbol(kind: IREdge['kind']): string {
  switch (kind) {
    case 'fwd':
      return '→';
    case 'bwd':
      return '←';
    case 'bi':
      return '↔';
    case 'dashed':
      return '⇢';
    case 'thick':
      return '⇒';
  }
}
