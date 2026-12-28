/**
 * Saved how-tos: the limits, the shapes, and the one judgement the screen and the server share, when a reply can be saved.
 * Pure on purpose: the screen imports this file, so it must not reach for the disk or the model.
 *
 * A how-to is only written when the person taps Keep. Invoking one puts its steps in front of the model as a note; the
 * note never changes a rule, and every tool call is still judged by policy.ts.
 */
import type { Entry } from './types';

/** Fewest successful tool steps a reply must have taken before it can be saved as a how-to. */
export const SKILL_MIN_STEPS = 2;
/** Most how-tos one Tic keeps. */
export const SKILLS_MAX = 20;
export const SKILL_NAME_MAX = 60;
export const SKILL_WHEN_MAX = 300;
export const SKILL_STEPS_MAX = 4000;

/** A saved how-to, as kept in its own Markdown file in the Tic's folder. */
export interface Skill {
  id: string;
  name: string;
  /** When to use it, in one sentence. */
  when: string;
  /** The steps, as Markdown. */
  steps: string;
  /** Drafted from words someone else wrote: information only, and tighter rules apply when it runs. */
  outside?: boolean;
  /** Drafted from the person's private data: kept on this Mac, and run only by the model on this Mac. */
  private?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** What a run of a how-to carries into a conversation. The flags are copied from the stored how-to. */
export interface SkillRef {
  id: string;
  name: string;
  steps: string;
  outside?: boolean;
  private?: boolean;
}

/** An entry as the screen gets it: `canSave` is set by the server on a reply that may be saved as a how-to. */
export type ViewEntry = Entry & { canSave?: boolean };

/** Successful tool steps in the turn that produced the reply at `index`: those after the person's last message before it. */
export function successfulSteps(entries: readonly Pick<Entry, 'role' | 'failed'>[], index: number): number {
  let count = 0;
  for (let at = index - 1; at >= 0; at -= 1) {
    const entry = entries[at]!;
    if (entry.role === 'you') break;
    if (entry.role === 'tool' && entry.failed !== true) count += 1;
  }
  return count;
}

/** A final reply that answers a request after enough successful steps. Replies that still ask for a tool are not final. */
export function canSaveAsSkill(entries: readonly Pick<Entry, 'role' | 'text' | 'failed' | 'toolCalls'>[], index: number): boolean {
  const entry = entries[index];
  if (!entry || entry.role !== 'tic' || entry.text.trim() === '' || (entry.toolCalls?.length ?? 0) > 0) return false;
  return successfulSteps(entries, index) >= SKILL_MIN_STEPS;
}

/** The words of a how-to as the screen edits them. */
export interface SkillWordsShape {
  name: string;
  when: string;
  steps: string;
}
