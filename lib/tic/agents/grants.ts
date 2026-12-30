/**
 * A grant: the person agrees, once, that a Tic's own agent may email named people, up to a daily count, until an end date.
 * It is bound to one agent fingerprint (instructions, tools, servers, skills, model, recipients): a change to any of them
 * ends it. Each send is counted before it goes: reserveSend takes the count under a lock and saves it; settleSend gives it
 * back only when the send certainly did not go. A send that may have gone stays counted.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import { inTurn, newId, ticFolder } from '../store';
import type { AgentFile } from './agentFile';

/** Most messages a grant may allow a day. */
export const GRANT_DAILY_MAX = 100;
/** Most log lines kept per grant. */
export const GRANT_LOG_MAX = 200;

export interface GrantEntry {
  at: number;
  to: string;
  ref: string;
  /** The day the send was counted on, YYYY-MM-DD. */
  day: string;
  /** Groups the entries of one send. */
  reservation: string;
  status: 'reserved' | 'sent' | 'not sent';
  undo: string;
}

export interface Grant {
  id: string;
  /** The Tic whose agent this is. */
  agentId: string;
  fingerprint: string;
  channel: string;
  recipients: string[];
  dailyCap: number;
  endsAt: number;
  createdAt: number;
  revokedAt?: number;
  /** Counted sends per day, keyed by YYYY-MM-DD in the person's time zone. */
  days: Record<string, number>;
  log: GrantEntry[];
}

/** The parts of an agent whose change ends a grant. Its name and examples are not part of it. */
/** The agreement's fingerprint. The Tic's own about text steers the agent too, so changing it ends the agreement as well. */
export function fingerprintAgent(agent: AgentFile, about = ''): string {
  const basis = JSON.stringify({
    instructions: agent.instructions,
    about,
    tools: [...agent.tools].sort(),
    servers: [...agent.servers].sort(),
    skills: [...agent.skills].sort(),
    model: agent.model,
    privateOnMac: agent.privateOnMac,
    recipients: [...agent.sendsTo].sort(),
  });
  return createHash('sha256').update(basis).digest('hex');
}

export type GrantCheck = { covers: true } | { covers: false; why: string };

export interface NewGrantInput {
  /** The Tic's about text, which is part of what was agreed. */
  about?: string;
  id: string;
  tic: string;
  channel: string;
  recipients: string[];
  dailyCap: number;
  endsAt: number;
  now: number;
  /** The fingerprint from grantFingerprint (skills and servers included). Defaults to the agent’s own shape. */
  fingerprint?: string;
}

/** A grant names only people the agent asked to send to, and stays within its daily limit. */
export function newGrant(agent: AgentFile, input: NewGrantInput): { ok: true; grant: Grant } | { ok: false; reason: string } {
  const asked = new Set(agent.sendsTo);
  const recipients = [...new Set(input.recipients.map((address) => address.trim().toLowerCase()))];
  if (!recipients.length) return { ok: false, reason: 'Name at least one person to send to.' };
  if (recipients.some((address) => !asked.has(address))) return { ok: false, reason: 'A grant can only name people the agent asked to send to.' };
  const top = Math.min(GRANT_DAILY_MAX, agent.limits.sendsPerDay);
  if (!Number.isInteger(input.dailyCap) || input.dailyCap < 1 || input.dailyCap > top) return { ok: false, reason: `The daily count must be from 1 to ${top}.` };
  if (input.endsAt <= input.now) return { ok: false, reason: 'The end date must be in the future.' };
  return {
    ok: true,
    grant: { id: input.id, agentId: input.tic, fingerprint: input.fingerprint ?? fingerprintAgent(agent, input.about ?? ''), channel: input.channel, recipients, dailyCap: input.dailyCap, endsAt: input.endsAt, createdAt: input.now, days: {}, log: [] },
  };
}

export interface GrantRequest {
  agentId: string;
  fingerprint: string;
  channel: string;
  /** Every address the send would reach. */
  recipients: string[];
  now: number;
  /** YYYY-MM-DD for `now` in the person's time zone. */
  dayKey: string;
  private: boolean;
  untrusted: boolean;
  paused: boolean;
}

/** Each check in order; the first failure is the reason the send asks. Pure. */
export function checkGrant(grant: Grant | undefined, request: GrantRequest): GrantCheck {
  if (!grant) return no('No one has agreed that this agent may send.');
  if (grant.revokedAt !== undefined) return no('The agreement was taken back.');
  if (request.paused) return no('The agent is paused.');
  if (request.now >= grant.endsAt) return no('The agreement has ended.');
  if (grant.agentId !== request.agentId || grant.fingerprint !== request.fingerprint) return no('The agent has changed since the agreement, so it needs agreeing again.');
  if (grant.channel !== request.channel) return no('This would go by a different channel than the one agreed.');
  if (request.private) return no('This conversation holds your private data, so it asks.');
  if (request.untrusted) return no('This conversation has read words someone else wrote, so it asks.');
  if (!request.recipients.length) return no('No recipient is named.');
  const allowed = new Set(grant.recipients);
  if (request.recipients.some((address) => !allowed.has(address.toLowerCase()))) return no('A recipient is not on the list you agreed.');
  const counted = grant.days[request.dayKey] ?? 0;
  if (counted + request.recipients.length > grant.dailyCap) return no(`The daily count of ${grant.dailyCap} is used up for today.`);
  return { covers: true };
}

const no = (why: string): GrantCheck => ({ covers: false, why });

/** Counts one finished send in the log. Pure: returns a new grant. */
export function recordGrantSend(grant: Grant, send: { now: number; dayKey: string; recipients: string[]; ref: string }): Grant {
  const reservation = newId('send');
  const count = (grant.days[send.dayKey] ?? 0) + send.recipients.length;
  const entries: GrantEntry[] = send.recipients.map((to) => ({ at: send.now, to, ref: send.ref, day: send.dayKey, reservation, status: 'sent', undo: UNDO_NONE }));
  return { ...grant, days: { ...grant.days, [send.dayKey]: count }, log: [...grant.log, ...entries].slice(-GRANT_LOG_MAX) };
}

export const UNDO_NONE = 'Cannot be unsent once it has gone; a follow-up can be sent instead.';

/** One press takes the grant back: nothing is sent under it after this. */
export function revokeGrant(grant: Grant, now: number): Grant {
  return grant.revokedAt === undefined ? { ...grant, revokedAt: now } : grant;
}

export { NotSentError } from './notSent';

const grantsFile = (ticId: string) => path.join(ticFolder(ticId), 'agents', 'grants.json');
const lockKey = (ticId: string) => `grants:${ticId}`;

export async function loadGrants(ticId: string): Promise<Grant[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(grantsFile(ticId), 'utf8'));
    return Array.isArray(parsed) ? (parsed as Grant[]) : [];
  } catch {
    return [];
  }
}

export async function saveGrants(ticId: string, grants: Grant[]): Promise<void> {
  await mkdir(path.dirname(grantsFile(ticId)), { recursive: true });
  await writeFileAtomic(grantsFile(ticId), `${JSON.stringify(grants, null, 2)}\n`);
}

export type Reservation = { ok: true; reservation: string } | { ok: false; why: string };

/** Checks and counts a send in one locked step, saved before the send goes. Two sends at the last place: one gets it. */
export function reserveSend(ticId: string, grantId: string, request: GrantRequest & { ref: string }): Promise<Reservation> {
  return inTurn(lockKey(ticId), async () => {
    const grants = await loadGrants(ticId);
    const grant = grants.find((item) => item.id === grantId);
    const check = checkGrant(grant, request);
    if (!grant || !check.covers) return { ok: false, why: check.covers ? 'No grant.' : check.why };
    const reservation = newId('send');
    const entries: GrantEntry[] = request.recipients.map((to) => ({ at: request.now, to, ref: request.ref, day: request.dayKey, reservation, status: 'reserved', undo: UNDO_NONE }));
    const next: Grant = { ...grant, days: { ...grant.days, [request.dayKey]: (grant.days[request.dayKey] ?? 0) + request.recipients.length }, log: [...grant.log, ...entries].slice(-GRANT_LOG_MAX) };
    await saveGrants(ticId, grants.map((item) => (item.id === grantId ? next : item)));
    return { ok: true, reservation };
  });
}

/** After the send: "sent" keeps the count; "not sent" gives it back; a send that may have gone keeps it counted. */
export function settleSend(ticId: string, grantId: string, reservation: string, outcome: 'sent' | 'not sent' | 'unknown'): Promise<void> {
  return inTurn(lockKey(ticId), async () => {
    if (outcome === 'unknown') return;
    const grants = await loadGrants(ticId);
    const grant = grants.find((item) => item.id === grantId);
    if (!grant) return;
    const mine = grant.log.filter((entry) => entry.reservation === reservation);
    const days = { ...grant.days };
    if (outcome === 'not sent') for (const entry of mine) days[entry.day] = Math.max(0, (days[entry.day] ?? 0) - 1);
    const log = grant.log.map((entry) => (entry.reservation === reservation ? { ...entry, status: outcome === 'sent' ? 'sent' as const : 'not sent' as const } : entry));
    await saveGrants(ticId, grants.map((item) => (item.id === grantId ? { ...grant, days, log } : item)));
  });
}
