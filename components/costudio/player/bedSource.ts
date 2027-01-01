/**
 * The music the editor plays for a film: the same bed the export mixes (lib/costudio/bed.ts bedFileFor). A composed bed that is not
 * the film's length is made again here, in the browser, from the same mood, seed and chord changes, so the preview's music runs for
 * the whole film and does not loop a shorter stored bed. While a person edits lengths the bed is made again only after they stop for
 * half a second, and the earlier music keeps playing until the new one is ready, so the preview does not go silent.
 */
import { useEffect, useRef, useState } from 'react';
import { composeBedBytes, cutsOf, needsRecompose } from '@/lib/costudio/bedPlan';
import type { MusicMood, Project } from '@/lib/costudio/types';

/** How long the film's length must stay still before its bed is made again. */
export const BED_SETTLE_MS = 500;

interface Ready { key: string; url: string }

/** The bed is made in a worker, so the page keeps answering while it is made; without workers it is made on the page. */
let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void }>();
/** Set when the worker file fails to load or fails while running: the page makes the bed itself from then on. */
let workerDown = false;

/** Rejected to everything waiting on the worker when it fails, so each one is made on the page instead. */
export class WorkerDownError extends Error {}

function pageWorker(): Worker | null {
  if (worker || workerDown || typeof Worker === 'undefined') return worker;
  const made = new Worker(new URL('./bedWorker.worker.ts', import.meta.url), { type: 'module' });
  worker = made;
  made.onmessage = (event: MessageEvent<{ id: number; bytes?: Uint8Array; error?: string }>) => {
    const job = waiting.get(event.data.id);
    if (!job) return;
    waiting.delete(event.data.id);
    if (event.data.bytes) job.resolve(event.data.bytes);
    else job.reject(new Error(event.data.error ?? 'The bed could not be made.'));
  };
  const down = () => {
    workerDown = true;
    worker = null;
    made.terminate();
    for (const [id, job] of waiting) {
      waiting.delete(id);
      job.reject(new WorkerDownError('The music worker could not run.'));
    }
  };
  made.onerror = down;
  made.onmessageerror = down;
  return made;
}

export function composeOffPage(input: { mood: MusicMood; seed: number; seconds: number; cuts: number[] }): Promise<Uint8Array> {
  const w = pageWorker();
  if (!w) return composeBedBytes(input);
  const id = nextId++;
  return new Promise<Uint8Array>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    w.postMessage({ id, ...input });
  }).catch((error: unknown) => {
    if (error instanceof WorkerDownError) return composeBedBytes(input);
    throw error;
  });
}

export function useBedSource(project: Pick<Project, 'music' | 'shots'>, total: number, stored: string | null): string | null {
  const made = project.music.made ?? null;
  const [ready, setReady] = useState<Ready | null>(null);
  const superseded = useRef<string[]>([]);
  const fits = !made || !needsRecompose(made, total);
  const cutsKey = cutsOf(project).join(',');
  const seconds = Math.round(total * 1000) / 1000;
  const key = fits || !made ? null : `${made.mood}|${made.seed}|${seconds}|${cutsKey}`;

  useEffect(() => {
    if (!key || !made) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cuts = cutsKey ? cutsKey.split(',').map(Number) : [];
    timer = setTimeout(() => {
      composeOffPage({ mood: made.mood, seed: made.seed, seconds, cuts })
        .then((bytes) => {
          if (cancelled) return;
          const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/wav' }));
          setReady((before) => {
            if (before) superseded.current.push(before.url);
            return { key, url };
          });
        })
        .catch(() => undefined);
    }, BED_SETTLE_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // The bed is named by its key (mood, seed, length and cut points), so the effect runs only when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A superseded bed is freed once the page has moved on from it; the one in use is kept until then.
  useEffect(() => {
    const old = superseded.current.splice(0);
    if (old.length === 0) return;
    const later = setTimeout(() => old.forEach((url) => URL.revokeObjectURL(url)), 5_000);
    return () => clearTimeout(later);
  });
  useEffect(() => () => {
    superseded.current.splice(0).forEach((url) => URL.revokeObjectURL(url));
  }, []);

  if (fits) return stored;
  // Until the new bed is ready the earlier one keeps playing. Only when there was none yet is there no music.
  return ready ? ready.url : null;
}
