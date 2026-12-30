/**
 * The one place decks and posters are written. Today the native writer in pptx.ts does it. When Codesign's engine is
 * merged, switch `writeSlides` to that engine's export; callers do not change.
 */
import { writeDeck } from './pptx';
import type { DocumentModel } from './model';

export type PictureMap = Map<string, { data: Buffer; type: 'png' | 'jpg'; width: number; height: number }>;

export function writeSlides(doc: DocumentModel, pictures: PictureMap): Promise<Buffer> {
  return writeDeck(doc, pictures);
}
