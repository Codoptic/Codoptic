import type { Editor } from '@tiptap/core';
import { docToMarkdown, type DocNode } from '../markdownDoc';

export type Box = HTMLElement & { editor: Editor };

/** What the message box holds, as it would be sent. */
export const wordsIn = (box: HTMLElement): string => docToMarkdown((box as Box).editor.getJSON() as DocNode);

/** Replaces the box's words, as selecting all and typing would. Call inside `act`. */
export function typeInBox(box: HTMLElement, words: string): void {
  const { editor } = box as Box;
  editor.view.dispatch(editor.state.tr.insertText(words, 1, editor.state.doc.content.size - 1));
}
