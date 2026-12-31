/**
 * The list of designs, asked for once and shared. Several parts of the home page and the command palette read it: a request
 * still on its way is joined, not repeated, and an answer is reused for a few seconds. `fresh` skips that reuse, for a
 * change the caller has just made (rename, copy, trash).
 */
import type { DesignSummary } from '@/lib/codesign/store';
import { listDesigns, type Reply } from './api';

/** How long an answer is reused before a new request is allowed to read the list again. */
export const LIST_REUSE_MS = 3000;

type ListReply = Reply<{ designs: DesignSummary[] }>;

let inflight: Promise<ListReply> | null = null;
let answered: { at: number; reply: ListReply } | null = null;

/** The designs on this Mac. Joins a request already on its way; reuses an answer from the last few seconds unless `fresh`. */
export function sharedDesignList(options: { fresh?: boolean; now?: () => number } = {}): Promise<ListReply> {
  const now = options.now ?? Date.now;
  if (inflight) return inflight;
  if (!options.fresh && answered && now() - answered.at < LIST_REUSE_MS) return Promise.resolve(answered.reply);
  const request = listDesigns()
    .then((reply) => {
      if (reply.status === 200) answered = { at: now(), reply };
      return reply;
    })
    .finally(() => {
      inflight = null;
    });
  inflight = request;
  return request;
}

/** Forgets the last answer, so the next read goes to the server. Used by tests. */
export function resetDesignListForTests(): void {
  inflight = null;
  answered = null;
}
