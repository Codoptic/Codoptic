/**
 * The model's text is streamed to the chat as it is written (Claude Code style). The runtime then
 * reports a final answer, which is often the same words as the model's last turn. This remembers the
 * last turn's text per run stream so the final answer is not printed a second time.
 */
const lastShown = new WeakMap<object, string>();

function normalise(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function noteShownText(emit: object, text: string): void {
  lastShown.set(emit, text);
}

/** True when `answer` was already shown as the model's last turn (whole, or as a part of it). */
export function wasAlreadyShown(emit: object, answer: string): boolean {
  const shown = normalise(lastShown.get(emit) ?? '');
  const wanted = normalise(answer);
  return Boolean(wanted) && Boolean(shown) && shown.includes(wanted);
}
