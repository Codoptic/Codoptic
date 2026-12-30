/**
 * Loads a design's own pictures from the store, as data addresses, so any caller that draws or exports a board gets them
 * without being told. A picture that cannot be read is listed as failed; nothing is drawn in its place.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Design } from '../types';
import { assetIdsOf } from '../preview';
import { DESIGN_ID, designsRoot } from '../store';

const PICTURE_MIME = /^image\/(png|jpeg|gif|webp)$/;
const FILE_NAME = /^[a-f0-9]{12}\.[a-z0-9]{2,4}$/;

export interface DesignPictures {
  /** Asset id to a data address, for every picture that was read. */
  urls: Record<string, string>;
  /** Picture ids whose bytes could not be read. */
  failed: string[];
}

/** Reads every picture of the design from its folder in the store. A design that is not in the store has none. */
export async function loadDesignPictures(design: Design): Promise<DesignPictures> {
  const urls: Record<string, string> = {};
  const failed: string[] = [];
  for (const [assetId, asset] of Object.entries(design.assets)) {
    if (!PICTURE_MIME.test(asset.mime)) continue;
    if (!DESIGN_ID.test(design.id) || !FILE_NAME.test(asset.file)) {
      failed.push(assetId);
      continue;
    }
    try {
      const bytes = await fs.readFile(path.join(designsRoot(), design.id, 'assets', asset.file));
      urls[assetId] = `data:${asset.mime};base64,${bytes.toString('base64')}`;
    } catch {
      failed.push(assetId);
    }
  }
  return { urls, failed };
}

/** The picture ids a board uses that could not be read. */
export function missingPicturesOf(design: Design, boardId: string, failed: string[]): string[] {
  const board = design.boards.find((b) => b.id === boardId);
  if (!board || failed.length === 0) return [];
  const used = assetIdsOf(board.root);
  return failed.filter((id) => used.has(id));
}
