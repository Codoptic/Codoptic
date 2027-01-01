/**
 * A card offers text to the chat's message box. The chat takes it on a new line and answers with a way to take it back (Undo),
 * which works only while the box still ends with that text: a person's own typing is never removed.
 */
export type DraftUndo = () => boolean;
export type DraftOffer = { text: string; undo?: DraftUndo };

export const DRAFT_EVENT = 'codoptic:draft';
/** The most text one card may add. What the person already has in the box is never cut. */
const LIMIT = 4000;

export function addDraftLine(box: string, text: string): string {
  const added = text.slice(0, LIMIT);
  return box.trim() ? `${box}\n${added}` : added;
}

/** Sent by a card from its own element, so the event reaches the chat that holds the card and no other. */
export function offerDraft(target: EventTarget | null, text: string): DraftUndo | undefined {
  const offer: DraftOffer = { text };
  target?.dispatchEvent(new CustomEvent(DRAFT_EVENT, { detail: offer, bubbles: true }));
  return offer.undo;
}

/** The chat's side: read and write its message box. `read` must return what is in the box now. */
export function chatDraftListener(read: () => string, write: (next: string) => void): (event: Event) => void {
  return (event) => {
    const offer = (event as CustomEvent<DraftOffer>).detail;
    const before = read();
    const after = addDraftLine(before, offer.text);
    write(after);
    offer.undo = () => {
      if (read() !== after) return false;
      write(before);
      return true;
    };
  };
}
