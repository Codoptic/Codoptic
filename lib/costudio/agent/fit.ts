/**
 * Form fixes the code makes itself, so the model is not refused for them: a line too long for its shot is cut back to the first
 * whole sentences that fit the shot's length at the voice's rate. A line whose first sentence alone is too long is left as it is,
 * and checks.ts refuses it with the word limit. Pure.
 */
import { wordsFits } from './checks';
import type { Op, Project } from '../types';

/** The line cut back to whole sentences that fit `seconds` at `rate` words a minute. The same line when it already fits. */
export function fitLine(line: string, seconds: number, rate: number): string {
  const text = line.trim();
  if (!text || wordsFits(text, seconds, rate).seconds <= seconds) return text;
  const most = Math.floor((seconds * rate) / 60);
  const sentences = text.match(/[^.!?]+[.!?]+["'”’)\]]*|[^.!?]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [text];
  const kept: string[] = [];
  let words = 0;
  for (const sentence of sentences) {
    const n = sentence.split(/\s+/).length;
    if (words + n > most) break;
    kept.push(sentence);
    words += n;
  }
  return kept.length ? kept.join(' ') : text;
}

/** The change's ops with every line made to fit its shot. A set_shot takes the shot's length, or a new length it sets. */
export function fitOps(ops: Op[], project: Project, rate: number): Op[] {
  return ops.map((op) => {
    if (op.op === 'set_shot' && typeof op.fields.line === 'string') {
      const shot = project.shots.find((s) => s.id === op.id);
      const seconds = op.fields.seconds ?? shot?.seconds;
      return seconds ? { ...op, fields: { ...op.fields, line: fitLine(op.fields.line, seconds, rate) } } : op;
    }
    if (op.op === 'add_shot' && typeof op.shot.line === 'string' && typeof op.shot.seconds === 'number') {
      return { ...op, shot: { ...op.shot, line: fitLine(op.shot.line, op.shot.seconds, rate) } };
    }
    return op;
  });
}
