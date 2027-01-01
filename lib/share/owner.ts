/**
 * The owner's side of sharing: reads a design from the Mac, builds the copy for the chosen boards, and makes or updates the
 * link. Only the person's own requests reach here (the route is behind the approval nonce); no tool of Tic or the coding agent does.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { readDesign, designsRoot } from '@/lib/codesign/store';
import type { Design } from '@/lib/codesign/types';
import { buildSnapshot, SNAPSHOT_MAX_BYTES, type AssetBytes, type ShareSnapshot } from './snapshot';
import { createLink, endLink, listLinks, updateLink, type ExpiryChoice, type LinkView } from './store';

const SAFE_FILE = /^[A-Za-z0-9._-]{1,200}$/;

/** A picture or font of the design, read from the design's own assets folder. Anything odd reads as missing. */
export function readDesignAsset(designId: string, design: Design): (assetId: string) => AssetBytes | null {
  return (assetId) => {
    const asset = design.assets[assetId];
    if (!asset || !SAFE_FILE.test(asset.file) || path.basename(asset.file) !== asset.file) return null;
    const file = path.join(designsRoot(), designId, 'assets', asset.file);
    try {
      if (statSync(file).size > SNAPSHOT_MAX_BYTES) return null;
      return {
        mime: asset.mime,
        base64: readFileSync(file).toString('base64'),
        family: asset.family,
        weight: asset.weight,
        style: asset.style,
      };
    } catch {
      return null;
    }
  };
}

export type ShareResult = { ok: true; snapshot: ShareSnapshot; chosen: string[] } | { ok: false; status: number; message: string };

/** The copy for the chosen boards of a design on this Mac, or why it cannot be made. */
export async function snapshotOf(designId: string, chosen: string[]): Promise<ShareResult> {
  const design = await readDesign(designId);
  if (!design) return { ok: false, status: 404, message: 'There is no such design.' };
  const known = [...new Set(chosen)].filter((id) => design.boards.some((board) => board.id === id));
  if (known.length === 0) return { ok: false, status: 400, message: 'Choose at least one board to share.' };
  try {
    return { ok: true, snapshot: buildSnapshot(design, known, readDesignAsset(designId, design)), chosen: known };
  } catch (error) {
    if (error instanceof Error && error.name === 'ShareTooLarge') return { ok: false, status: 413, message: error.message };
    throw error;
  }
}

/** Makes a link to the chosen boards. The key is returned once, here, and is never kept in clear. */
export async function shareDesign(designId: string, chosen: string[], expiry: ExpiryChoice): Promise<(ShareResult & { ok: true; key: string; link: LinkView }) | Exclude<ShareResult, { ok: true }>> {
  const made = await snapshotOf(designId, chosen);
  if (!made.ok) return made;
  const { record, key } = createLink({ designId, snapshot: made.snapshot, expiry, chosen: made.chosen });
  const { keyHash: _hidden, ...link } = record;
  void _hidden;
  return { ok: true, snapshot: made.snapshot, chosen: made.chosen, key, link };
}

/** Replaces a link's copy with the design as it is now. The link itself stays the same. */
export async function refreshLink(designId: string, linkId: string): Promise<{ ok: true; link: LinkView } | { ok: false; status: number; message: string }> {
  const existing = listLinks(designId).find((link) => link.id === linkId && link.endedAt === null);
  if (!existing) return { ok: false, status: 404, message: 'That link is not open.' };
  const made = await snapshotOf(designId, existing.chosen);
  if (!made.ok) return made;
  const link = updateLink(linkId, made.snapshot);
  return link ? { ok: true, link } : { ok: false, status: 404, message: 'That link is not open.' };
}

/** Stops a link at once, for a design it belongs to. */
export function stopLink(designId: string, linkId: string): boolean {
  if (!listLinks(designId).some((link) => link.id === linkId)) return false;
  return endLink(linkId);
}
