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
