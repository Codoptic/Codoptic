/**
 * The music the editor plays for a film: the same bed the export mixes (lib/costudio/bed.ts bedFileFor). A composed bed that is not
 * the film's length is made again here, in the browser, from the same mood, seed and chord changes, so the preview's music runs for
 * the whole film and does not loop a shorter stored bed. While a person edits lengths the bed is made again only after they stop for
 * half a second, and the earlier music keeps playing until the new one is ready, so the preview does not go silent.
 */
import { useEffect, useRef, useState } from 'react';
import { composeBedBytes, cutsOf, needsRecompose } from '@/lib/costudio/bedPlan';
import type { Project } from '@/lib/costudio/types';

/** How long the film's length must stay still before its bed is made again. */
export const BED_SETTLE_MS = 500;

interface Ready { key: string; url: string }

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
      composeBedBytes({ mood: made.mood, seed: made.seed, seconds, cuts })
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
