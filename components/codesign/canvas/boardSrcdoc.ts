/**
 * The document a board frame shows. Now the core's preview document: sandboxed, with its own content policy and bridge.
 * The frame runs with allow-scripts only; it has no same-origin and no network.
 */
import { previewDocument } from '@/lib/codesign/preview';
import type { Design } from '@/lib/codesign/types';

export function boardSrcdoc(design: Design, boardId: string): string {
  return previewDocument(design, boardId);
}
