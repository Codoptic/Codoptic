import { listTics, saveTic } from '../store';
import { putAgent } from './agentRoutine';

import { GALLERY, type GalleryItem } from './galleryItems';
import { START, parseAgentFile, renderAgentFile } from './agentFile';

export { GALLERY };
export type { GalleryItem };

/** Checks an example against the same rules a saved agent must meet. Returns the problems, empty when it is fine. */
export function galleryProblems(entry: GalleryItem): string[] {
  const problems: string[] = [];
  const round = parseAgentFile(renderAgentFile(entry.agent));
  if (!round.ok) problems.push(`does not save as a file: ${round.reason}`);
  for (const start of entry.agent.starts) if (!START.test(start)) problems.push(`start “${start}” is not known`);
  if (entry.agent.sendsTo.length) problems.push('names people to email');
  if (entry.agent.limits.sendsPerDay !== 0) problems.push('allows sends');
  if (!entry.agent.examples.length) problems.push('has no examples');
  return problems;
}

/** Makes a Tic from a gallery example. It is saved paused, so nothing runs or sends until the person resumes and agrees. */
export async function startExample(id: string): Promise<{ ok: true; name: string } | { ok: false; reason: string }> {
  const entry = GALLERY.find((candidate) => candidate.id === id);
  if (!entry) return { ok: false, reason: 'No example has that name.' };
  const existing = new Set((await listTics()).map((tic) => tic.name.toLowerCase()));
  let name = entry.agent.name;
  for (let n = 2; existing.has(name.toLowerCase()); n += 1) name = `${entry.agent.name.slice(0, 70)} ${n}`;
  const tic = await saveTic({ name, colour: 'teal', about: entry.agent.purpose });
  const { name: _name, ...spec } = entry.agent;
  await putAgent(tic.id, { ...spec, paused: true });
  return { ok: true, name };
}
