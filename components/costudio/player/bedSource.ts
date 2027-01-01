/**
 * The music the editor plays for a film: the same bed the export mixes (lib/costudio/bed.ts bedFileFor). A composed bed that is not
 * the film's length is made again here, in the browser, from the same mood, seed and chord changes, so the preview's music runs for
 * the whole film and does not loop a shorter stored bed. Until it is ready no bed plays. An uploaded file, or a bed that already
 * fits, is played as stored.
 */
import { useEffect, useState } from 'react';
import { composeBedBytes, cutsOf, needsRecompose } from '@/lib/costudio/bedPlan';
import type { Project } from '@/lib/costudio/types';

interface Ready { key: string; url: string }

export function useBedSource(project: Pick<Project, 'music' | 'shots'>, total: number, stored: string | null): string | null {
  const made = project.music.made ?? null;
  const [ready, setReady] = useState<Ready | null>(null);
  const fits = !made || !needsRecompose(made, total);
  const cutsKey = cutsOf(project).join(',');
  const seconds = Math.round(total * 1000) / 1000;
  const key = fits || !made ? null : `${made.mood}|${made.seed}|${seconds}|${cutsKey}`;

  useEffect(() => {
    if (!key || !made) return;
    let cancelled = false;
    let url: string | null = null;
    const cuts = cutsKey ? cutsKey.split(',').map(Number) : [];
    composeBedBytes({ mood: made.mood, seed: made.seed, seconds, cuts })
      .then((bytes) => {
        if (cancelled) return;
        url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/wav' }));
        setReady({ key, url });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // The bed is named by its key (mood, seed, length and cut points), so the effect runs only when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (fits) return stored;
  return ready && ready.key === key ? ready.url : null;
}
