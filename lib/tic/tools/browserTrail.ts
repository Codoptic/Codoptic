/**
 * A short record of a browser task, kept per conversation, so a long task can carry on after a restart without starting
 * again. It holds the page's address without its query, what was done and what changed. It never holds the words typed.
 * It is written beside Tic's own state, one file per conversation, and stops after the last steps.
 */
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { ticRoot } from '../store';

export interface TrailStep {
  at: number;
  /** Host and path of the page, without its query. */
  page: string;
  /** What was done, in words. Never a value typed. */
  did: string;
  /** What changed on the page after it: the address, the words, or nothing. */
  changed?: string;
  /** Made while the conversation held private data: shown again only while it does, so no outside model reads it later. */
  private?: true;
}

/** Steps kept per conversation, and steps and characters shown to the model. */
export const TRAIL_KEEP = 40;
const SHOWN_STEPS = 12;
const SHOWN_CHARS = 1_200;
/** Older steps belong to another task. */
const SAME_TASK_MS = 12 * 3_600_000;

export const trailDirOf = (): string => path.join(ticRoot(), 'browser-trail');

const fileOf = (dir: string, ticId: string): string => path.join(dir, `${ticId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);

/** Host and path only: a query can hold what the person searched for. */
export function pageLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return 'this page';
  }
}

const isStep = (value: unknown): value is TrailStep => {
  const step = value as Partial<TrailStep> | null;
  return Boolean(step) && typeof step?.at === 'number' && typeof step.page === 'string' && typeof step.did === 'string';
};

export async function readTrail(dir: string, ticId: string): Promise<TrailStep[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(fileOf(dir, ticId), 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(isStep).slice(-TRAIL_KEEP) : [];
  } catch {
    return [];
  }
}

/** One write at a time per conversation, so two steps at once do not lose each other. */
const queues = new Map<string, Promise<void>>();

export function addStep(dir: string, ticId: string, step: TrailStep): Promise<void> {
  const file = fileOf(dir, ticId);
  const next = (queues.get(file) ?? Promise.resolve()).then(async () => {
    const steps = [...(await readTrail(dir, ticId)), step].slice(-TRAIL_KEEP);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(file, JSON.stringify(steps));
  });
  queues.set(file, next.catch(() => undefined));
  return next;
}

/** The newest steps that fit, oldest first, in plain words. Empty when there are none. */
export function trailText(all: TrailStep[], facts: { private: boolean }, now = Date.now()): string {
  const steps = all.filter((step) => now - step.at < SAME_TASK_MS && (facts.private || !step.private));
  if (!steps.length) return '';
  const lines = steps.slice(-SHOWN_STEPS).map((step) => `- ${new Date(step.at).toISOString().slice(11, 16)} ${step.page}: ${step.did}${step.changed ? ` (${step.changed})` : ''}`);
  while (lines.length > 1 && lines.join('\n').length > SHOWN_CHARS) lines.shift();
  return `Earlier in this task, oldest first (Tic's own record; the words typed are not kept):\n${lines.join('\n')}`;
}
