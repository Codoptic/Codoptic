'use client';

import { Plus } from 'lucide-react';
import { useRef } from 'react';
import type { Job, Shot } from '@/lib/costudio/types';
import { ShotCard } from './ShotCard';

export interface StoryboardProps {
  filmId: string;
  shots: Shot[];
  jobs: Job[];
  selectedId: string | null;
  phone: boolean;
  onSelect: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onMakePicture: (id: string) => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onAdd: () => void;
}

/** The shots in order as a grid (on a phone, one at a time with a swipe). Drag with the mouse or move with Alt and the arrow keys. */
export function Storyboard(props: StoryboardProps) {
  const { shots, jobs, selectedId, phone } = props;
  const dragging = useRef<string | null>(null);

  if (shots.length === 0) {
    return (
      <div className="grid place-items-center gap-3 rounded-xl border border-dashed border-ink-700 p-8 text-center">
        <p className="text-sm text-ink-300">No shots yet. The film is planned from its sentence, shot by shot.</p>
        <button type="button" onClick={props.onAdd} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-ink-600 px-4 text-sm text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <Plus size={16} strokeWidth={1.8} aria-hidden />Add a shot
        </button>
      </div>
    );
  }

  return (
    <ol aria-label="Shots in order" className={phone ? 'flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 [scrollbar-width:none]' : 'grid grid-cols-2 gap-3 xl:grid-cols-3'}>
      {shots.map((shot, i) => (
        <li key={shot.id} className={phone ? 'w-[78%] shrink-0 snap-center' : ''}>
          <ShotCard
            filmId={props.filmId}
            shot={shot}
            number={i + 1}
            total={shots.length}
            jobs={jobs}
            selected={shot.id === selectedId}
            onSelect={() => props.onSelect(shot.id)}
            onMove={(to) => props.onMove(shot.id, to)}
            onMakePicture={() => props.onMakePicture(shot.id)}
            onDuplicate={() => props.onDuplicate(shot.id)}
            onRemove={() => props.onRemove(shot.id)}
            onDragStart={() => { dragging.current = shot.id; }}
            onDrop={() => {
              const from = dragging.current;
              dragging.current = null;
              if (from && from !== shot.id) props.onMove(from, i);
            }}
          />
        </li>
      ))}
    </ol>
  );
}
