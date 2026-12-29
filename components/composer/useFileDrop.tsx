'use client';

import { Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';

/**
 * A place files can be dropped on. During a drag a browser hides the files themselves and says only that there are some,
 * so this looks at the drag's types: reading `files` there is always empty, which is why a drop was never accepted.
 */
const carriesFiles = (data: DataTransfer | null | undefined) => Array.from(data?.types ?? []).includes('Files');

export function useFileDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  // Entering a child also leaves its parent, so the drags are counted and the cover goes at nought.
  const depth = useRef(0);
  const reset = () => {
    depth.current = 0;
    setOver(false);
  };

  // A file let go beside the drop place would otherwise open in the tab and lose the message being written.
  useEffect(() => {
    const keep = (event: globalThis.DragEvent) => {
      if (carriesFiles(event.dataTransfer)) event.preventDefault();
    };
    const done = () => reset();
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    window.addEventListener('dragend', done);
    window.addEventListener('drop', done);
    return () => {
      window.removeEventListener('dragover', keep);
      window.removeEventListener('drop', keep);
      window.removeEventListener('dragend', done);
      window.removeEventListener('drop', done);
    };
  }, []);

  return {
    over,
    handlers: {
      onDragEnter: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return;
        event.preventDefault();
        depth.current += 1;
        setOver(true);
      },
      onDragOver: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      },
      onDragLeave: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return;
        depth.current -= 1;
        if (depth.current <= 0) reset();
      },
      onDrop: (event: DragEvent) => {
        if (!carriesFiles(event.dataTransfer)) return;
        event.preventDefault();
        reset();
        const files = Array.from(event.dataTransfer.files ?? []);
        if (files.length) onFiles(files);
      },
    },
  };
}

/** Covers the drop place while files are over it. The place needs `relative`. */
export function DropCover({ over, label = 'Drop to attach' }: { over: boolean; label?: string }) {
  if (!over) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-2 z-40 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent bg-ink-950/85 text-ink-100">
      <Upload size={28} className="text-accent" />
      <span className="text-sm font-semibold">{label}</span>
    </div>
  );
}
