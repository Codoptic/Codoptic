/**
 * The page's calls for an improve-by-number goal: the card (propose, try, start), the goal's view, Stop and a note. Each returns
 * words the card can show; nothing here decides anything.
 */
import type { ImproveSettings } from '../runtime/goalStore';
import type { NumberChoice } from '@/lib/improve/choices';
import type { ImproveView } from '@/lib/improve/view';
import { fetchWithTimeout } from './fetchWithTimeout';
import { describeNetworkError } from './networkError';

export interface ImproveProvider {
  providerId: string;
  model: string;
  apiKey: string;
}

export interface ImproveCardProposal {
  sentence: string;
  settings: ImproveSettings;
  reason: string;
}

export interface TryResult {
  ok: boolean;
  value?: number;
  error?: string;
  sample: string;
  notices: string[];
  /** The numbers the output holds, each with the rule that reads it: pressed on the card, no pattern is typed. */
  choices: NumberChoice[];
  /** The files and scripts the loop freezes for this command: they may not change while it runs. */
  frozen: string[];
}

/** The card for a sentence. `card` is null when no measure was proposed; `unreachable` says the model could not be asked at all, and `refused` is why this folder cannot start a run. */
export async function proposeImproveCard(sentence: string, provider: ImproveProvider, projectRoot?: string, printed?: { command: string; output: string }): Promise<{ card: ImproveCardProposal | null; unreachable: boolean; refused?: string }> {
  try {
    const response = await fetchWithTimeout('/api/improve/propose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sentence, ...provider, ...(projectRoot ? { projectRoot } : {}), ...(printed ? { command: printed.command, output: printed.output } : {}) }), timeoutMs: 20_000 });
    if (!response.ok) {
      const refused = response.status === 409 ? ((await response.json().catch(() => ({}))) as { error?: string }).error : undefined;
      return { card: null, unreachable: response.status >= 500, ...(refused ? { refused } : {}) };
    }
    const body = (await response.json()) as { card: { settings: ImproveSettings; reason: string } | null; unreachable?: boolean };
    return { card: body.card ? { sentence, settings: body.card.settings, reason: body.card.reason } : null, unreachable: body.unreachable === true };
  } catch {
    return { card: null, unreachable: true };
  }
}

/** One run of the measure for the card. */
export async function tryImproveMeasure(input: Pick<ImproveSettings, 'command' | 'rule'> & { projectRoot: string }): Promise<TryResult> {
  try {
    const response = await fetchWithTimeout('/api/improve/try', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), timeoutMs: 150_000 });
    const body = (await response.json()) as Partial<TryResult>;
    return { ok: body.ok === true, value: body.value, error: body.error, sample: body.sample ?? '', notices: body.notices ?? [], choices: body.choices ?? [], frozen: body.frozen ?? [] };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error), sample: '', notices: [], choices: [], frozen: [] };
  }
}

/** Starts the goal for the session. Returns the goal's view, or the words the server gave. */
export async function startImproveGoal(sessionId: string, body: { projectRoot: string; projectName: string; improve: ImproveSettings } & ImproveProvider): Promise<{ ok: true; goal: unknown } | { ok: false; error: string }> {
  try {
    const response = await fetchWithTimeout(`/api/code-space/goals/${encodeURIComponent(sessionId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), timeoutMs: 30_000 });
    const json = (await response.json().catch(() => ({}))) as { goal?: unknown; error?: string };
    return response.ok && json.goal ? { ok: true, goal: json.goal } : { ok: false, error: json.error ?? 'The goal did not start.' };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error) };
  }
}

/** Stops the session's improve loop. The best version is kept. */
export async function stopImproveGoal(sessionId: string): Promise<boolean> {
  try {
    const response = await fetchWithTimeout(`/api/code-space/goals/${encodeURIComponent(sessionId)}`, { method: 'DELETE', timeoutMs: 15_000 });
    return response.ok;
  } catch {
    return false;
  }
}

/** Sends a note to the agent's next round. Returns the words the server gave when it is refused. */
export async function sendImproveNote(sessionId: string, note: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const response = await fetchWithTimeout(`/api/code-space/goals/${encodeURIComponent(sessionId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }), timeoutMs: 15_000 });
    if (response.ok) return { ok: true };
    const json = (await response.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: json.error ?? 'The note was not saved.' };
  } catch (error) {
    return { ok: false, error: describeNetworkError(error) };
  }
}

/** The session's improve goal as the server has it: the goal and its loop's view. Null when there is none, or the server cannot be reached. */
export async function fetchImproveView(sessionId: string): Promise<{ goal: { status: string; condition: string; usedMs: number; maxMs: number }; improve: ImproveViewWire } | null> {
  try {
    const response = await fetchWithTimeout(`/api/code-space/goals/${encodeURIComponent(sessionId)}`, { timeoutMs: 10_000 });
    if (!response.ok) return null;
    const body = (await response.json()) as { goal: { status: string; condition: string; usedMs: number; maxMs: number } | null; improve?: ImproveViewWire };
    return body.goal && body.improve ? { goal: body.goal, improve: body.improve } : null;
  } catch {
    return null;
  }
}

/** The loop's view as the route sends it (lib/improve/view.ts). */
export type ImproveViewWire = ImproveView;
