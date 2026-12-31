/**
 * The two or three plain sentences the agent says after a film is planned: what the film is, what was left out, and what to
 * do next. Built by code so a weak model cannot promise pictures that are not coming. Pure.
 */

export interface PlanReply {
  title: string;
  kind: string;
  shots: number;
  seconds: number;
  /** The shot numbers whose line was left out because it repeated an earlier shot. */
  dropped: number[];
  /** What the person still has to say, most important first. Only the first is asked. */
  asks: string[];
  /** False when no picture maker is set up; undefined when the route does not say. */
  pictureMaker?: boolean;
}

export function planReply(p: PlanReply): string {
  const sentences = [`Made "${p.title}": ${p.shots} shots, about ${p.seconds} seconds (${p.kind}).`];
  for (const n of p.dropped) sentences.push(`Shot ${n} has no line, because it said what an earlier shot said.`);
  // One question at most: the first line of what is missing, cut at its question mark.
  const question = p.asks[0]?.trim().split(/(?<=\?)/)[0];
  if (question) sentences.push(`One thing is missing: ${question}`);
  sentences.push(p.pictureMaker === false ? 'No picture maker is set up yet, so the shots show as cards until one is.' : 'Play shows a draft of the film at once.');
  return sentences.join(' ');
}
