'use client';

import { GripVertical, MoreHorizontal, RefreshCw, Copy, Trash2, Camera, Clock } from 'lucide-react';
import { useState, type DragEvent, type KeyboardEvent } from 'react';
import type { Job, Shot } from '@/lib/costudio/types';
import { firstWords, pictureState } from '../model/shotState';
import { keyboardMove } from '../model/reorder';
import { Menu } from '@/components/ui';
import { assetUrl } from '../api';
import { chosenStill } from '../model/shotState';

export interface ShotCardProps {
  shot: Shot;
  /** The film the shot belongs to: its pictures are addressed from it. */
  filmId: string;
  number: number;
  jobs: Job[];
  selected: boolean;
  total: number;
  onSelect: () => void;
  onMove: (to: number) => void;
  onMakePicture: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onDragStart: () => void;
  onDrop: () => void;
}

/** One shot on the storyboard: its still, number, length, the first words of its line, and its picture's state. */
export function ShotCard(props: ShotCardProps) {
  const { shot, number, jobs, selected, total } = props;
  const [over, setOver] = useState(false);
  const picture = pictureState(shot, jobs);
  const still = chosenStill(shot);
  const job = jobs.find((j) => j.shot === shot.id && (j.state === 'running' || j.state === 'waiting'));

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!e.altKey) return;
    const to = keyboardMove(number - 1, e.key, total);
    if (to === null) return;
    e.preventDefault();
    props.onMove(to);
  };

  return (
    <div
      data-shot={shot.id}
      tabIndex={0}
      aria-label={`Shot ${number}: ${shot.name}. ${shot.seconds} seconds. ${picture.says}. Alt and arrow keys move it.`}
      aria-current={selected ? 'true' : undefined}
      draggable
      onDragStart={props.onDragStart}
      onDragOver={(e: DragEvent) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: DragEvent) => { e.preventDefault(); setOver(false); props.onDrop(); }}
      onClick={props.onSelect}
      onFocus={props.onSelect}
      onKeyDown={onKey}
      className={`group relative grid cursor-pointer gap-2 rounded-xl border bg-ink-950 p-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${selected ? 'border-accent' : 'border-ink-700 hover:border-ink-500'} ${over ? 'ring-2 ring-accent/60' : ''}`}
    >
      <div className="relative grid aspect-video place-items-center overflow-hidden rounded-lg bg-ink-900">
        {still ? <img src={assetUrl(props.filmId, still.asset)} alt="" loading="lazy" className="h-full w-full object-cover" /> : <Camera size={22} strokeWidth={1.4} className="text-ink-600" aria-hidden />}
        {job ? (
          <span className="absolute inset-x-0 bottom-0 h-1 bg-ink-800" role="progressbar" aria-label="Picture progress" aria-valuenow={job.progress === null ? undefined : Math.round(job.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
            <span className="block h-full bg-accent" style={{ width: `${Math.round((job.progress ?? 0.15) * 100)}%` }} />
          </span>
        ) : null}
        <span className="absolute left-1.5 top-1.5 rounded bg-ink-950/80 px-1.5 text-xs font-semibold text-ink-100">{number}</span>
      </div>

      <div className="flex min-w-0 items-start gap-1">
        <GripVertical size={14} strokeWidth={1.8} aria-hidden className="mt-0.5 shrink-0 text-ink-500" />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate text-sm font-medium text-ink-100" title={shot.name}>{shot.name}</span>
          <span className="flex items-center gap-1 text-xs text-ink-400"><Clock size={12} strokeWidth={1.8} aria-hidden />{shot.seconds} s</span>
          {shot.line ? <span className="line-clamp-2 break-words text-xs text-ink-300">{firstWords(shot.line)}</span> : null}
        </div>
        <Menu
          label={`Shot ${number} actions`}
          side="bottom"
          items={[
            { id: 'picture', label: 'New picture', hint: 'Keeps the old picture as a take', icon: RefreshCw, onSelect: props.onMakePicture },
            { id: 'copy', label: 'Duplicate', icon: Copy, onSelect: props.onDuplicate },
            { id: 'remove', label: 'Remove', icon: Trash2, tone: 'stop', separated: true, onSelect: props.onRemove },
          ]}
          trigger={(t) => (
            <button {...t} type="button" aria-label={`Actions for shot ${number}`} title="Shot actions" onClick={(e) => { e.stopPropagation(); t.onClick(); }} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:h-8 md:w-8">
              <MoreHorizontal size={16} strokeWidth={1.8} aria-hidden />
            </button>
          )}
        />
      </div>

      <p className={`text-xs ${picture.state === 'failed' ? 'text-red-300' : picture.state === 'older' ? 'text-accent-warm' : 'text-ink-500'}`}>{picture.says}</p>
      {picture.state === 'failed' ? (
        <button type="button" onClick={(e) => { e.stopPropagation(); props.onMakePicture(); }} className="inline-flex min-h-11 w-fit items-center rounded-md border border-ink-600 px-3 text-xs text-ink-100 hover:border-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:min-h-8">Try again</button>
      ) : null}
    </div>
  );
}
