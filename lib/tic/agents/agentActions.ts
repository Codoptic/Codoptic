/**
 * The screen's actions on an agent: pause and resume, take the agreement back, import a file (after the person has seen
 * its review), and remove the agent. Each one reuses the store and routine functions; none sends anything.
 */
import { listTics, saveTic } from '../store';
import { putAgent, dropAgent } from './agentRoutine';
import { importAgent, type ImportReview } from './shareAgent';
import { keepVersion, readVersion } from './agentStore';
import { loadGrants, revokeGrant, saveGrants } from './grants';

export async function setAgentPaused(ticId: string, paused: boolean): Promise<void> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) throw new Error('That Tic has no agent.');
  const spec: Partial<NonNullable<typeof tic.agent>> = { ...tic.agent };
  delete spec.paused;
  delete spec.routineIds;
  delete spec.routineId;
  delete spec.pausedReason;
  await putAgent(ticId, { ...(spec as Omit<NonNullable<typeof tic.agent>, 'paused' | 'routineId'>), paused });
}

/**
 * Puts an earlier version back. The current version is kept first, so this can be undone the same way. The restored agent
 * starts paused. Its instructions differ from the agreed ones, so any agreement is ended by the change, as for any change.
 */
export async function restoreAgentVersion(ticId: string, version: number): Promise<{ ok: true } | { ok: false; reason: string }> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return { ok: false, reason: 'That Tic has no agent.' };
  const earlier = await readVersion(ticId, tic.name, version);
  if (!earlier) return { ok: false, reason: `Version ${version} is not kept any more.` };
  const current = { name: tic.name, ...tic.agent };
  delete (current as { paused?: boolean }).paused;
  await keepVersion(ticId, current as Parameters<typeof keepVersion>[1]);
  const { name: _name, ...restored } = earlier;
  await putAgent(ticId, { ...restored, version: tic.agent.version + 1, paused: true });
  return { ok: true };
}

/** Takes every agreed send back at once. Nothing is sent under the agreement after this. */
export async function takeBackAgreement(ticId: string, now = Date.now()): Promise<number> {
  const grants = await loadGrants(ticId);
  const active = grants.filter((grant) => grant.revokedAt === undefined);
  await saveGrants(ticId, grants.map((grant) => revokeGrant(grant, now)));
  return active.length;
}

/** Makes a Tic from an agent file. The file's own grant is never used: the agent starts paused, with nothing agreed. */
export async function importAgentFile(text: string, acknowledged: boolean): Promise<{ ok: true; review: ImportReview; tic: string } | { ok: false; reason: string }> {
  const outcome = importAgent(text);
  if (!outcome.ok) return { ok: false, reason: outcome.reason };
  if (outcome.review.flags.length && !acknowledged) return { ok: false, reason: 'Read the lines flagged in the review first, then confirm.' };
  const taken = new Set((await listTics()).map((tic) => tic.name.toLowerCase()));
  let name = outcome.review.agent.name;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${outcome.review.agent.name.slice(0, 70)} ${n}`;
  const tic = await saveTic({ name, colour: 'violet', about: outcome.review.agent.purpose });
  const { name: _name, ...spec } = outcome.review.agent;
  // The file's recipients are what it asks for. They stay a request: no grant is made, and it starts paused.
  await putAgent(tic.id, { ...spec, paused: true });
  return { ok: true, review: outcome.review, tic: tic.id };
}

export { dropAgent };

/** Sets which servers an agent may use. Only servers already on the list can be named. A change asks again for any agreement. */
export async function setAgentServers(ticId: string, servers: string[], known: readonly string[]): Promise<{ ok: true } | { ok: false; reason: string }> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return { ok: false, reason: 'That Tic has no agent.' };
  const unknown = servers.filter((name) => !known.includes(name));
  if (unknown.length) return { ok: false, reason: `No server called ${unknown[0]} is on your list.` };
  const spec: Partial<NonNullable<typeof tic.agent>> = { ...tic.agent };
  const paused = tic.agent.paused === true;
  delete spec.paused;
  delete spec.routineIds;
  delete spec.routineId;
  delete spec.pausedReason;
  await putAgent(ticId, { ...(spec as Omit<NonNullable<typeof tic.agent>, 'paused' | 'routineId'>), servers: [...new Set(servers)], paused });
  return { ok: true };
}
