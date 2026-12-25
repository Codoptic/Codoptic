'use client';

import type { PointerEvent } from 'react';

/** The edge between two panes. Drag it, use the arrow keys, or double-click to go back to the usual width. */
export function ResizeHandle({ label, width, min, max, usual, grows, onChange }: { label: string; width: number; min: number; max: number; usual: number; /** Which way the pane grows as the edge moves. */ grows: 'left' | 'right'; onChange: (width: number) => void }) {
  const clamp = (value: number) => Math.round(Math.max(min, Math.min(max, value)));
  const sign = grows === 'right' ? 1 : -1;
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const startX = event.clientX;
    handle.setPointerCapture(event.pointerId);
    const move = (next: globalThis.PointerEvent) => onChange(clamp(width + sign * (next.clientX - startX)));
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', end);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onChange(clamp(usual))}
      onKeyDown={(event) => {
        const step = event.key === 'ArrowRight' ? 24 : event.key === 'ArrowLeft' ? -24 : 0;
        if (!step) return;
        event.preventDefault();
        onChange(clamp(width + sign * step));
      }}
      className="group relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-ink-700 before:absolute before:inset-y-0 before:-left-1.5 before:w-3 hover:bg-accent focus-visible:bg-accent"
    />
  );
}
