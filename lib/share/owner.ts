/**
 * The owner's side of sharing: reads a design from the Mac, builds the copy for the chosen boards, and makes or updates the
 * link. Only the person's own requests reach here (the route is behind the approval nonce); no tool of Tic or the coding agent does.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { readDesign, designsRoot, withDesignLock } from '@/lib/codesign/store';
import type { Design } from '@/lib/codesign/types';
import { buildSnapshot, SNAPSHOT_MAX_BYTES, type AssetBytes, type ShareSnapshot } from './snapshot';
import { cleanPicture, toAssetBytes } from './clean';
import { bundledFacesFor, faceCss } from '@/lib/codesign/fonts';
import { readBundledFace } from '@/lib/codesign/fonts-read';
import { createLinkForLiveDesign, DesignGone, endLink, isOpen, listLinks, NO_LEFT_OUT, updateLink, withLinkLock, type ExpiryChoice, type LeftOut, type LinkView } from './store';
import { removeHiddenText, UNCHECKED_MESSAGE, type ListedText } from './hiddenText';
import { descriptionsToReview } from './descriptions';

const SAFE_FILE = /^[A-Za-z0-9._-]{1,200}$/;

/**
 * The pictures and fonts the chosen boards use, read from the design's own assets folder and cleaned of everything but their
 * pixels. A picture that cannot be read or cleaned is left out (the boards then show it as empty, and the panel says so).
 */
export async function cleanedAssets(designId: string, design: Design, boards: Design['boards']): Promise<{ assets: Map<string, AssetBytes>; leftOut: string[] }> {
  const found = new Set<string>();
  const text = JSON.stringify(boards);
  for (const m of text.matchAll(/asset:([A-Za-z0-9_-]{1,64})/g)) found.add(m[1]!);
  for (const m of text.matchAll(/asset\(([A-Za-z0-9_-]{1,64})\)/gi)) found.add(m[1]!);
  const out = new Map<string, AssetBytes>();
  const leftOut: string[] = [];
  for (const id of found) {
    const asset = design.assets[id];
    if (!asset || !SAFE_FILE.test(asset.file) || path.basename(asset.file) !== asset.file) continue;
    const file = path.join(designsRoot(), designId, 'assets', asset.file);
    const name = asset.name || asset.file;
    try {
      if (statSync(file).size > SNAPSHOT_MAX_BYTES) {
        leftOut.push(name);
        continue;
      }
      const raw = readFileSync(file);
      const from = { family: asset.family, weight: asset.weight, style: asset.style };
      if (asset.mime === 'font/woff2') {
        out.set(id, { mime: asset.mime, base64: raw.toString('base64'), ...from });
        continue;
      }
      const cleaned = await cleanPicture(raw, asset.mime);
      // A file that cannot be cleaned is left out, and the panel says so by name. It is never sent as it is.
      if (cleaned) out.set(id, toAssetBytes(cleaned, from));
      else leftOut.push(name);
    } catch {
      leftOut.push(name);
    }
  }
  return { assets: out, leftOut };
}

/** The texts the check listed for the owner: taken out, kept because not checked, and words of forms not on show. */
export interface TextLists {
  removedTexts: ListedText[];
  notChecked: ListedText[];
  notOnShow: ListedText[];
  /** Texts that would have been left out and are kept, because the owner chose Keep it for them. */
  kept: ListedText[];
}

/** The lists of a check, in the form the link keeps them. */
function leftOutOf(lists: TextLists): LeftOut {
  return { removed: lists.removedTexts, notChecked: lists.notChecked, notOnShow: lists.notOnShow };
}

export type ShareResult = ({ ok: true; snapshot: ShareSnapshot; chosen: string[]; leftOut: string[] } & TextLists) | { ok: false; status: number; message: string };

/** The copy for the chosen boards of a design on this Mac, or why it cannot be made. */
export async function snapshotOf(designId: string, chosen: string[], keep: string[] = []): Promise<ShareResult> {
  const design = await readDesign(designId);
  if (!design) return { ok: false, status: 404, message: 'There is no such design.' };
  const known = [...new Set(chosen)].filter((id) => design.boards.some((board) => board.id === id));
  if (known.length === 0) return { ok: false, status: 400, message: 'Choose at least one board to share.' };
  const { assets, leftOut } = await cleanedAssets(designId, design, design.boards.filter((board) => known.includes(board.id)));
  try {
    // The bundled faces the chosen boards use (not the whole design's), as data addresses, so Play and the copy look the same.
    const chosenBoards = design.boards.filter((board) => known.includes(board.id));
    const faces = await Promise.all(bundledFacesFor({ ...design, boards: chosenBoards }).map(async (face) => {
      const bytes = await readBundledFace(face);
      return bytes ? faceCss(face, `data:font/woff2;base64,${bytes.toString('base64')}`) : '';
    }));
    const built = buildSnapshot(design, known, (id) => assets.get(id) ?? null, Date.now(), faces.join(' '));
    // Drawn in a browser, every text that cannot be seen is taken out. With no browser nothing is checked, so no copy is made.
    const checked = await removeHiddenText(built, { keep });
    return { ok: true, snapshot: checked.snapshot, chosen: known, leftOut, removedTexts: checked.removedTexts, notChecked: checked.notChecked, notOnShow: checked.notOnShow, kept: checked.kept };
  } catch (error) {
    if (error instanceof Error && error.name === 'ShareTooLarge') return { ok: false, status: 413, message: error.message };
    if (error instanceof Error && error.name === 'HiddenTextUnchecked') return { ok: false, status: 503, message: UNCHECKED_MESSAGE };
    throw error;
  }
}

/** Makes a link to the chosen boards. The key is returned once, here, and is never kept in clear. */
export async function shareDesign(designId: string, chosen: string[], expiry: ExpiryChoice, keep: string[] = []): Promise<(ShareResult & { ok: true; key: string; link: LinkView; descriptions: string[] }) | Exclude<ShareResult, { ok: true }>> {
  const made = await snapshotOf(designId, chosen, keep);
  if (!made.ok) return made;
  // Made under the design's lock, the same lock trashing takes. A design trashed while its copy was read gets no link.
  const created = await withDesignLock(designId, async () => {
    try {
      // The kept texts are those the check found and kept, so a key that matched nothing is not remembered.
      return createLinkForLiveDesign({ designId, snapshot: made.snapshot, expiry, chosen: made.chosen, kept: made.kept.map((text) => text.key), left: leftOutOf(made) });
    } catch (error) {
      if (error instanceof DesignGone) return null;
      throw error;
    }
  });
  if (!created) return { ok: false, status: 404, message: 'There is no such design.' };
  const { record, key } = created;
  const link = listLinks(designId).find((view) => view.id === record.id);
  if (!link) return { ok: false, status: 500, message: 'The link could not be read back.' };
  // Descriptions the owner should read before the link goes out (a blind visitor hears them; the board does not show them).
  return { ok: true, snapshot: made.snapshot, chosen: made.chosen, leftOut: made.leftOut, removedTexts: made.removedTexts, notChecked: made.notChecked, notOnShow: made.notOnShow, kept: made.kept, key, link, descriptions: descriptionsToReview(made.snapshot) };
}

/** What Update can answer: the link is updated, or it stops to say which texts the new copy would leave out. */
export type RefreshOutcome =
  | { ok: true; link: LinkView }
  | { ok: true; pending: true; newlyLeftOut: ListedText[] }
  | { ok: false; status: number; message: string };

/** Refusal for Update and Keep it on a link whose time has run out. Nothing is written. */
const EXPIRED: { ok: false; status: number; message: string } = { ok: false, status: 410, message: 'This link has expired. Make a new one.' };

/**
 * Replaces a link's copy with the design as it is now. The link itself stays the same. A Keep it (`keep`) puts one left-out text
 * back; Update without `confirm` stops first when the copy would leave out a text it did not leave out last time.
 */
export function refreshLink(designId: string, linkId: string, options: { keep?: string; confirm?: boolean } = {}): Promise<RefreshOutcome> {
  // One at a time per link: the kept list is read and written inside the lock, so two Keep its at once both stay.
  return withLinkLock(linkId, () => refreshLinkNow(designId, linkId, options));
}

async function refreshLinkNow(designId: string, linkId: string, options: { keep?: string; confirm?: boolean }): Promise<RefreshOutcome> {
  const existing = listLinks(designId).find((link) => link.id === linkId && link.endedAt === null);
  if (!existing) return { ok: false, status: 404, message: 'That link is not open.' };
  if (!isOpen(existing, Date.now())) return EXPIRED;
  const before = existing.left ?? NO_LEFT_OUT;
  const keepOf = options.keep === undefined ? undefined : before.removed.find((text) => text.key === options.keep);
  if (options.keep !== undefined && keepOf?.keepable === false) return { ok: false, status: 400, message: 'A text no visitor can read cannot be kept.' };
  if (options.keep !== undefined && !keepOf) {
    return { ok: false, status: 404, message: 'That text is no longer left out of this copy.' };
  }
  // Kept texts stay kept; a Keep it adds one. A kept text the design no longer has simply matches nothing and is dropped.
  const keep = [...(existing.kept ?? []), ...(options.keep !== undefined ? [options.keep] : [])];
  const made = await snapshotOf(designId, existing.chosen, keep);
  if (!made.ok) return made;
  // The link may have expired or ended while its copy was made. Checked again here, with nothing awaited before the write.
  const now = Date.now();
  const still = listLinks(designId).find((link) => link.id === linkId);
  if (!still || still.endedAt !== null) return { ok: false, status: 404, message: 'That link is not open.' };
  if (!isOpen(still, now)) return EXPIRED;
  const newlyLeftOut = made.removedTexts.filter((text) => !before.removed.some((old) => old.key === text.key));
  if (options.keep === undefined && !options.confirm && newlyLeftOut.length > 0) return { ok: true, pending: true, newlyLeftOut };
  const link = updateLink(linkId, made.snapshot, now, { kept: made.kept.map((text) => text.key), left: leftOutOf(made) });
  if (link) return { ok: true, link };
  return { ok: false, status: 404, message: 'That link is not open.' };
}

/** Stops a link at once, for a design it belongs to. */
export function stopLink(designId: string, linkId: string): boolean {
  if (!listLinks(designId).some((link) => link.id === linkId)) return false;
  return endLink(linkId);
}
