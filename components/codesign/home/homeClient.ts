/** The calls the Design home makes. Each one is a plain request to a Codesign route; nothing here calls a model. */
import type { Design, DesignOp } from '@/lib/codesign/types';
import { newRequestId } from '../client/planChange';
import { BLANK_SIZES, blankBoard, kindChoice, kindOps, resolveKind, titleFromPrompt, type BlankSize } from './homeModel';

export const OFFER_KEY = (id: string) => `codesign.offer.${id}`;
/** The kind the person chose in the home box, in words (such as "Web page"), kept for the design's chat. */
export const OFFER_KIND_KEY = (id: string) => `codesign.offerKind.${id}`;

/** The kind the home box chose for a design, in words, or undefined when none was chosen or storage is blocked. */
export function offeredKind(id: string): string | undefined {
  try {
    return sessionStorage.getItem(OFFER_KIND_KEY(id)) ?? undefined;
  } catch {
    return undefined;
  }
}

export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function call<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T & { error?: string } }> {
  const res = await fetch(`/api/codesign${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { status: res.status, body };
}

const failure = (error: unknown, fallback: string): { ok: false; error: string } => ({ ok: false, error: typeof error === 'string' ? error : fallback });

/** The colour and type tokens of a design, as operations that copy them into another design. */
export function copyTokensOps(source: Design): DesignOp[] {
  return source.tokens.map((token) => ({ op: 'token.put', token: { ...token } }) as DesignOp);
}

/** Makes a design from the box: the kind, a title from its first words, optional pictures and a design system. The words wait for the editor's chat. */
export async function createFromBox(input: { prompt: string; kind: string; files: File[]; systemFrom?: string }): Promise<Outcome<{ id: string; skipped: string[] }>> {
  const prompt = input.prompt.trim();
  if (!prompt) return { ok: false, error: 'Write what you would like to design first.' };
  const kind = resolveKind(input.kind, prompt);
  const made = await call<{ design: Design }>('', { method: 'POST', body: JSON.stringify({ kind: kindChoice(kind).board, title: titleFromPrompt(prompt) }) });
  if (made.status !== 201 || !made.body.design) return failure(made.body.error, 'The design could not be made. Check that Codoptic is running, then try again.');
  const design = made.body.design;
  const skipped: string[] = [];

  // One change makes the board the chosen kind (web page or app screens) and copies the design system, if one was chosen.
  let ops: DesignOp[] = kindOps(kind, design.boards[0]?.id ?? 'board-1');
  if (input.systemFrom) {
    const source = await call<{ design: Design }>(`/${input.systemFrom}`);
    if (source.status === 200 && source.body.design) ops = [...ops, ...copyTokensOps(source.body.design)];
  }
  if (ops.length > 0) {
    await call(`/${design.id}/change`, { method: 'POST', body: JSON.stringify({ base: design.revision, by: 'person', ops, requestId: newRequestId() }) });
  }
  for (const file of input.files) {
    const res = await fetch(`/api/codesign/${design.id}/assets`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': file.name.replace(/[^\x20-\x7e]/g, '_').slice(0, 120) }, body: file });
    if (res.status !== 201) skipped.push(file.name);
  }
  try {
    sessionStorage.setItem(OFFER_KEY(design.id), prompt);
    // Web page and app screens are both screen boards, so the chosen kind travels to the agent in words as well.
    if (kind !== 'auto') sessionStorage.setItem(OFFER_KIND_KEY(design.id), kindChoice(kind).label);
  } catch {
    // A blocked store: the editor opens without the words, and the person can type them again.
  }
  return { ok: true, id: design.id, skipped };
}

/** A blank design of a size: one empty board at that size. */
export async function createBlank(sizeId: string): Promise<Outcome<{ id: string }>> {
  const size: BlankSize = BLANK_SIZES.find((s) => s.id === sizeId) ?? BLANK_SIZES[0]!;
  const made = await call<{ design: Design }>('', { method: 'POST', body: JSON.stringify({ kind: 'empty', title: 'Untitled design' }) });
  if (made.status !== 201 || !made.body.design) return failure(made.body.error, 'The design could not be made. Try again.');
  const design = made.body.design;
  const added = await call(`/${design.id}/change`, {
    method: 'POST',
    body: JSON.stringify({ base: design.revision, by: 'person', ops: [{ op: 'board.add', board: blankBoard(size, design.pages[0]?.id ?? 'page-1') }], requestId: newRequestId() }),
  });
  if (added.status !== 200) return failure(added.body.error, 'The blank design could not be sized. Open it and try again.');
  return { ok: true, id: design.id };
}

export async function renameDesign(id: string, revision: number, title: string): Promise<Outcome> {
  const clean = title.trim().slice(0, 200);
  if (!clean) return { ok: false, error: 'A design needs a name.' };
  const res = await call(`/${id}/change`, { method: 'POST', body: JSON.stringify({ base: revision, by: 'person', ops: [{ op: 'title', title: clean }], requestId: newRequestId() }) });
  return res.status === 200 ? { ok: true } : failure(res.body.error, 'The name could not be changed. Try again.');
}

export async function duplicateDesign(id: string): Promise<Outcome<{ id: string }>> {
  const res = await call<{ design: Design }>(`/${id}/duplicate`, { method: 'POST' });
  return res.status === 201 && res.body.design ? { ok: true, id: res.body.design.id } : failure(res.body.error, 'The design could not be copied. Try again.');
}

export async function trashDesign(id: string): Promise<Outcome> {
  const res = await call(`/${id}`, { method: 'DELETE' });
  return res.status === 200 ? { ok: true } : failure(res.body.error, 'The design could not be moved to the trash.');
}

export async function restoreDesign(id: string): Promise<Outcome> {
  const res = await call(`/trash/${id}`, { method: 'POST' });
  return res.status === 200 ? { ok: true } : failure(res.body.error, 'The design could not be put back.');
}

/** A picture of the first board, cached by revision, so it changes when the design does. */
export function thumbUrl(id: string, revision: number): string {
  return `/api/codesign/${id}/export/thumb?v=${revision}`;
}
