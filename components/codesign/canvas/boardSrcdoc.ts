/**
 * The document a board frame shows. Now the core's preview document: sandboxed, with its own content policy and bridge.
 * The frame runs with allow-scripts only; it has no same-origin and no network.
 */
import { previewDocument } from '@/lib/codesign/preview';
import type { Design } from '@/lib/codesign/types';

/**
 * The board's document. `assets` maps a picture's id to its data address once the editor has read its bytes: the frame has no
 * network, so a picture only shows from there.
 */
export function boardSrcdoc(design: Design, boardId: string, assets?: Record<string, string>): string {
  return previewDocument(design, boardId, assets ? { assets } : {});
}
