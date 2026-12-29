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

/**
 * The part of `answer` the user has not seen yet. The runtime's answer often starts with the model's
 * own closing words and then adds status lines (files changed, validation). Sentences the model's
 * last turn already contained are dropped, so only the new status reaches the chat.
 */
export function unshownRemainder(emit: object, answer: string): string {
  const shown = normalise(lastShown.get(emit) ?? '');
  if (!shown) return answer;
  const isShown = (part: string) => shown.includes(normalise(part));
  const kept: string[] = [];
  for (const block of blocksOf(answer)) {
    // Code is kept or dropped whole: a missing line would change what it says.
    if (/^\s*(?:```|~~~)/.test(block)) {
      if (!isShown(block)) kept.push(block);
      continue;
    }
    // Each sentence keeps the space or line break that followed it, so a list stays a list.
    const parts = block.split(/((?<=[.!?])\s+(?=\S))/);
    let text = '';
    for (let index = 0; index < parts.length; index += 2) {
      const sentence = parts[index]!;
      if (normalise(sentence) && !isShown(sentence)) text += sentence + (parts[index + 1] ?? '');
    }
    if (text.trim()) kept.push(text.trimEnd());
  }
  return kept.join('\n\n');
}

/** Paragraphs, with a fenced block kept in one piece whatever blank lines it holds. */
function blocksOf(text: string): string[] {
  const blocks: string[] = [];
  let lines: string[] = [];
  let fence = '';
  const end = () => {
    if (lines.some((line) => line.trim())) blocks.push(lines.join('\n'));
    lines = [];
  };
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
    if (fence) {
      lines.push(line);
      if (mark.startsWith(fence) && line.trim() === mark) {
        fence = '';
        end();
      }
    } else if (mark) {
      end();
      fence = mark;
      lines.push(line);
    } else if (line.trim()) lines.push(line);
    else end();
  }
  end();
  return blocks;
}
