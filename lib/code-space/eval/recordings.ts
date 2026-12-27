import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { AskReviewer } from '../runtime/codeReview';
import type { ReviewReport } from '../runtime/tools/context';

/**
 * A reviewer's answers, kept by what was asked: the same tool, prompt and change give the same key. A replay then needs no
 * model, and a rule that changes the prompt is a new call with no recording, which is reported rather than guessed at.
 */
export type Recordings = Record<string, ReviewReport>;

export function recordingKey(input: { tool: { name: string }; system: string; task: string }): string {
  return createHash('sha256').update(`${input.tool.name}\n${input.system}\n${input.task}`).digest('hex');
}

function readRecordings(file: string): Recordings {
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, 'utf8')) as Recordings;
}

/** Wraps a reviewer so each answer is written to `file` as it arrives. Existing recordings in the file are kept. */
export function recordingAsk(inner: AskReviewer, file: string): AskReviewer {
  const saved = readRecordings(file);
  return async (input) => {
    const report = await inner(input);
    saved[recordingKey(input)] = report;
    writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`, 'utf8');
    return report;
  };
}

/** A reviewer that answers from `file` only. A call with no recording throws, and the eval reports it. */
export function replayAsk(file: string): AskReviewer {
  const saved = readRecordings(file);
  return async (input) => {
    const report = saved[recordingKey(input)];
    if (!report) throw new Error(`No recording for this reviewer call (${input.tool.name}). Record it with a live run first.`);
    return report;
  };
}
