'use client';

import { CircleDashed, Link, Move, Unlink, type LucideIcon } from 'lucide-react';
import { Tooltip } from '@/components/ui';
import type { EvidenceState } from '@/lib/diagram-drift/evidence';
import type { Evidence } from './useNodeEvidence';

const ICON: Record<EvidenceState, LucideIcon> = { linked: Link, moved: Move, removed: Unlink, 'no-source': CircleDashed };
const COLOUR: Record<EvidenceState, string> = {
  linked: 'text-accent-cool',
  moved: 'text-warn',
  removed: 'text-danger',
  'no-source': 'text-ink-400',
};
const BADGE = 18;

/**
 * A small icon beside each box with its source state. It sits over the canvas, not in the picture, so exports and
 * the SVG never include it. The icon differs by state, and the tooltip gives the words.
 */
export function EvidenceBadges({
  evidence,
  nodes,
  boxes,
  viewport,
}: {
  evidence: Evidence;
  nodes: Array<{ id: string; name: string }>;
  boxes: Record<string, { x: number; y: number; width: number; height: number }>;
  viewport: { x: number; y: number; scale: number };
}) {
  return (
    <div data-evidence-layer className="pointer-events-none absolute inset-0 z-[5]">
      {nodes.map((node) => {
        const item = evidence[node.name];
        const box = boxes[node.id];
        if (!item || !box) return null;
        const Icon = ICON[item.state];
        const left = viewport.x + (box.x + box.width) * viewport.scale - BADGE / 2;
        const top = viewport.y + box.y * viewport.scale - BADGE / 2;
        return (
          <div key={node.id} className="pointer-events-auto absolute" style={{ left, top }}>
            <Tooltip text={`${node.name}: ${item.text}`}>
              <span
                role="img"
                aria-label={item.text}
                data-evidence={item.state}
                className={`flex h-[18px] w-[18px] items-center justify-center rounded-full border border-ink-700 bg-ink-900 ${COLOUR[item.state]}`}
              >
                <Icon size={12} strokeWidth={2.25} aria-hidden />
              </span>
            </Tooltip>
          </div>
        );
      })}
    </div>
  );
}
