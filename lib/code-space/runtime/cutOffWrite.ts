/**
 * A file write cut off at the output limit keeps what arrived.
 *
 * Re-bench sys1: asked to write a 138k-character SPEC.md, the model put the whole file in one create_files call. The reply
 * hit the output limit, the cut-off call was refused, and the model wrote the same file again from the start with a
 * larger limit, minutes of output thrown away each time. Here the complete lines that arrived are written through the
 * normal create_files path (permission, ledger, checkpoint, review), and the model is told where the file stops so it
 * can append the rest. Files earlier in the same call arrived whole and are written as sent.
 */
import { closePartialJson } from '@/lib/agent/providers/partialJson';
import type { ToolCall } from '@/lib/agent/providers';

export interface SalvagedWrite {
  input: { files: Array<{ path: string; content: string; reason: string; append?: boolean }> };
  /** The file that was cut, with how much of it is kept. Absent when the cut fell outside any file's content. */
  cut?: { path: string; keptChars: number; keptLines: number; lastLine: string };
}

/** Below this, a cut-off file is not worth keeping: rewriting it costs little. */
const MIN_KEPT_CHARS = 400;

export function salvageCutOffWrite(call: ToolCall): SalvagedWrite | null {
  if (call.name !== 'create_files' || !call.partialArguments) return null;
  const closed = closePartialJson(call.partialArguments);
  const files = (closed?.value as { files?: unknown } | undefined)?.files;
  if (!closed || !Array.isArray(files)) return null;
  const entries = files.filter((file): file is Record<string, unknown> => Boolean(file) && typeof file === 'object');
  const out: SalvagedWrite['input']['files'] = [];
  let cut: SalvagedWrite['cut'];
  entries.forEach((file, index) => {
    if (typeof file.path !== 'string' || !file.path.trim() || typeof file.content !== 'string') return;
    const append = file.append === true;
    const reason = typeof file.reason === 'string' && file.reason.trim() ? file.reason : 'Write file';
    const isCut = closed.cutKey === 'content' && index === entries.length - 1;
    if (!isCut) {
      out.push({ path: file.path, content: file.content, reason, ...(append ? { append } : {}) });
      return;
    }
    // Keep whole lines only: a line cut halfway would be written as if it were finished.
    const end = file.content.lastIndexOf('\n');
    if (end < 0 || end + 1 < MIN_KEPT_CHARS) return;
    const kept = file.content.slice(0, end + 1);
    const lines = kept.split('\n');
    out.push({ path: file.path, content: kept, reason: `${reason} (first part: the reply was cut off at the output limit)`, ...(append ? { append } : {}) });
    cut = { path: file.path, keptChars: kept.length, keptLines: lines.length - 1, lastLine: lines[lines.length - 2] ?? '' };
  });
  if (!out.length) return null;
  return { input: { files: out }, ...(cut ? { cut } : {}) };
}

/** What the model is told after a salvaged write ran. */
export function salvageNote(salvage: SalvagedWrite, written: boolean): string {
  if (!salvage.cut) {
    return written
      ? '\n\n[Your reply hit the output limit, but every file in this call arrived whole and was written.]'
      : '';
  }
  const { path, keptChars, keptLines, lastLine } = salvage.cut;
  if (!written) {
    return `\n\n[Your reply hit the output limit while writing ${path}, and the part that arrived could not be written (see above). Write ${path} in parts: create it with the first part, then add each further part with create_files and append: true, each part well under the limit.]`;
  }
  return `\n\n[Your reply hit the output limit while writing ${path}. The ${keptLines} complete lines that arrived (${keptChars} characters) were written; the file now ends with this line:\n${lastLine.slice(0, 200)}\nDo not write it again from the start. Add the rest with create_files {path: "${path}", content: <the next part>, append: true}, in parts of at most about 40 KB each.]`;
}

/** Lines a part must share with the end of a file before it counts as that end sent again: a blank or a stray brace is not enough. */
const MIN_OVERLAP_LINES = 3;

/** The file's lines, without the empty line its final newline leaves. */
function linesOf(text: string): string[] {
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

/**
 * How many leading lines of a part repeat the last lines of the file, exactly, or 0. Taken from the largest count down, so a
 * part that starts again from earlier in the file is joined at its real end.
 */
export function overlapLines(existing: string, part: string): number {
  const have = linesOf(existing);
  const sent = part.split('\n');
  for (let count = Math.min(have.length, sent.length); count >= MIN_OVERLAP_LINES; count -= 1) {
    const tail = have.slice(-count);
    if (tail.every((line, index) => line === sent[index]) && tail.some((line) => line.trim() !== '')) return count;
  }
  return 0;
}

/**
 * What a refused part is told: how long the file is and how it ends, so the model sends only what comes after it. Sending the
 * whole file again was what a refusal used to cost.
 */
export function partRefusal(filePath: string, existing: string): string {
  const lines = linesOf(existing);
  return `${filePath} has ${lines.length} lines. Its last three lines are:\n${lines.slice(-3).join('\n')}\nSend only the rest, starting on the line after them, with create_files {path: "${filePath}", content: <the rest>, append: true}. Do not send the lines already there.`;
}
