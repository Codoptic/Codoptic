export type Side = 'top' | 'bottom' | 'right';

export interface Place {
  left: number;
  top: number;
}

const GAP = 6;
const EDGE = 8;

/** Where a floating box goes beside its trigger: on the side asked for, on the other when it does not fit, and always inside the window. */
export function placeBeside(
  trigger: { left: number; top: number; bottom: number; width: number },
  box: { width: number; height: number },
  view: { width: number; height: number },
  side: Side,
  align: 'start' | 'center' | 'end' = 'center',
): Place {
  if (side === 'right' && trigger.left + trigger.width + GAP + box.width <= view.width - EDGE) {
    const middle = (trigger.top + trigger.bottom - box.height) / 2;
    return { left: trigger.left + trigger.width + GAP, top: Math.max(EDGE, Math.min(middle, view.height - box.height - EDGE)) };
  }
  const above = trigger.top - GAP - box.height;
  const below = trigger.bottom + GAP;
  const fitsAbove = above >= EDGE;
  const fitsBelow = below + box.height <= view.height - EDGE;
  const top = side === 'top' ? (fitsAbove || !fitsBelow ? above : below) : fitsBelow || !fitsAbove ? below : above;
  const wanted = align === 'start' ? trigger.left : align === 'end' ? trigger.left + trigger.width - box.width : trigger.left + trigger.width / 2 - box.width / 2;
  return {
    left: Math.max(EDGE, Math.min(wanted, view.width - box.width - EDGE)),
    top: Math.max(EDGE, Math.min(top, view.height - box.height - EDGE)),
  };
}
