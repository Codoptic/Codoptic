/**
 * The screen's plan of the film: where every shot sits and how long it is. It is lib/costudio/timeline.ts, the same rule the film is
 * rendered with. A line not yet spoken uses an estimate; a line that has been spoken uses its real length from the server.
 */
import { useEffect, useMemo, useState } from 'react';
import { BREATH_SECONDS, estimateSpoken, place, type Plan, type Spoken } from '@/lib/costudio/timeline';
import type { Project, Shot } from '@/lib/costudio/types';
import type { LineNeed } from '../model/trim';
import { timings } from '../api';

/** How long before a timing request that failed is sent again, and when the page is seen again. */
export const TIMING_RETRY_MS = 3000;

/** The words a shot says, as one line of single spaces: the same split the voice and the timings use. */
function wordsOf(text: string): string {
  return text.trim().split(/\s+/).filter(Boolean).join(' ');
}

/**
 * The real spoken line of a shot, only when it is still the line the shot says. A line changed since it was spoken keeps its estimate
 * until the voice is made again, so the plan and the captions never show the old words.
 */
export function saidAsLine(shot: Pick<Shot, 'id' | 'line'>, real: Spoken): Spoken[string] | undefined {
  const got = real[shot.id];
  if (!got) return undefined;
  const words = wordsOf(shot.line);
  return words !== '' && words === got.words.map((w) => w.text).join(' ') ? got : undefined;
}

/** The spoken lines that are still the lines the shots say. */
export function liveSpoken(project: Pick<Project, 'shots'>, real: Spoken): Spoken {
  const out: Spoken = {};
  for (const shot of project.shots) {
    const got = saidAsLine(shot, real);
    if (got) out[shot.id] = got;
  }
  return out;
}

/** The words of each line, spread evenly over its estimated length, for lines not yet spoken. */
export function estimateSpokenFor(project: Pick<Project, 'shots' | 'voice'>): Spoken {
  const out: Spoken = {};
  for (const shot of project.shots) {
    const words = shot.line.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const seconds = estimateSpoken(shot.line, project.voice.rate);
    out[shot.id] = { seconds, words: words.map((text, k) => ({ text, start: (k * seconds) / words.length, end: ((k + 1) * seconds) / words.length })) };
  }
  return out;
}

/** The plan of the film: the real spoken lengths where they exist, the estimate everywhere else. */
export function planFor(project: Project, real: Spoken): Plan {
  return place(project, { ...estimateSpokenFor(project), ...liveSpoken(project, real) });
}

/** The film's plan and the real spoken lines it was made from, kept up to date as the film changes and as lines are spoken. */
export function useSpokenState(filmId: string, project: Project | null, refresh = 0): { plan: Plan; spoken: Spoken } {
  const [real, setReal] = useState<Spoken>({});
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // A request that failed is not given up: it is sent again after a few seconds, and when the page is seen again.
    // The last lengths that were read are kept until a new reading comes.
    const load = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      timings(filmId)
        .then((r) => {
          if (!live) return;
          if (r.ok) setReal(r.spoken);
          else timer = setTimeout(load, TIMING_RETRY_MS);
        })
        .catch(() => {
          if (live) timer = setTimeout(load, TIMING_RETRY_MS);
        });
    };
    const seen = () => {
      if (document.visibilityState === 'visible') load();
    };
    load();
    document.addEventListener('visibilitychange', seen);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [filmId, project?.rev, project?.voice.name, project?.voice.rate, refresh]);
  const plan = useMemo(() => (project ? planFor(project, real) : { placed: [], total: 0 }), [project, real]);
  return { plan, spoken: real };
}

/** The film's plan, kept up to date as the film changes and as lines are spoken. */
export function useSpokenPlan(filmId: string, project: Project | null, refresh = 0): Plan {
  return useSpokenState(filmId, project, refresh).plan;
}

/** The length a shot's line needs, with whether the voice has made it: the real length if spoken, else the estimate. Null without a line. */
export function lineNeedFor(project: Pick<Project, 'shots' | 'voice'>, spoken: Spoken, shot: Shot): LineNeed | null {
  if (!shot.line.trim()) return null;
  const real = saidAsLine(shot, spoken);
  if (real) return { seconds: real.seconds + BREATH_SECONDS, spoken: true };
  const estimate = estimateSpokenFor(project)[shot.id];
  return estimate ? { seconds: estimate.seconds + BREATH_SECONDS, spoken: false } : null;
}
