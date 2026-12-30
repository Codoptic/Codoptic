/**
 * When Codoptic starts and a tidy-up was cut off, Tic says so in one line and offers "Finish" and "Put it back". Nothing is
 * changed here: the choice is the person's, made in the chat.
 */
import path from 'node:path';
import { appendEntry } from '../store';
import { allRuns, loadPlan, readEntries } from './journal';

export const FINISH_WORDS = ['Finish', 'Put it back'] as const;

/** The tidy-ups that were applying when Codoptic stopped, with how many files had moved. */
export async function cutOffTidyUps(): Promise<{ runId: string; root: string; planId: string; moved: number }[]> {
  const cut = [];
  for (const meta of await allRuns()) {
    if (meta.status !== 'applying') continue;
    const plan = await loadPlan(meta.planId);
    const moved = (await readEntries(meta.runId)).filter((entry) => entry.t === 'done').length;
    cut.push({ runId: meta.runId, root: path.basename(plan?.root ?? meta.root), planId: meta.planId, moved });
  }
  return cut;
}

/** Puts one line in the chat for each tidy-up cut off, with the two choices. Returns how many were offered. */
export async function offerCutOffTidyUps(ticId: string, append: (id: string, entry: Parameters<typeof appendEntry>[1]) => Promise<unknown> = appendEntry): Promise<number> {
  const cut = await cutOffTidyUps();
  for (const item of cut) {
    await append(ticId, {
      // Tic's own message, so the two buttons show under it: Finish completes the tidy-up, Put it back undoes what moved.
      role: 'tic',
      text: `The tidy-up of ${item.root} was cut off after ${item.moved} ${item.moved === 1 ? 'file' : 'files'}, so it is not finished. Finish it, or put back what moved.`,
      choices: { options: [...FINISH_WORDS], multi: false },
    });
  }
  return cut.length;
}
