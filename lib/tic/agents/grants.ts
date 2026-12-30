/**
 * A grant: the person agrees, once, that an agent may send to named people, up to a daily count, until an end date. It is
 * bound to one agent fingerprint (its instructions, tools, servers, skills, model and recipients), so a change to any of
 * them ends it and it asks again. Checks run here, in code, at the moment of the send; the model never decides them.
 *
 * A grant lifts only a send question, and only when the conversation has no private data, no words someone else wrote and
 * no hand-over from another Tic. Buying, deleting, sharing and public posts are never covered (see policy.ts).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '@/lib/code-space/runtime/atomicWrite';
import type { AgentFile } from './agentFile';
import { ticFolder } from '../store';

/** Most messages a grant may allow a day. The agent's own limit also applies. */
export const GRANT_DAILY_MAX = 100;
/** Most log lines kept for one grant. Older lines are dropped, never silently counted as undone. */
export const GRANT_LOG_MAX = 200;

export interface GrantEntry {
  at: number;
  to: string;
  /** A short reference to what was sent, for the list. */
  ref: string;
  /** Plain words for undoing it, or why it cannot be undone. */
  undo: string;
}

export interface Grant {
  id: string;
  agentId: string;
  fingerprint: string;
  channel: string;
  recipients: string[];
  dailyCap: number;
  endsAt: number;
  createdAt: number;
  revokedAt?: number;
  /** Messages sent per day, keyed by YYYY-MM-DD in the person's time zone. */
  days: Record<string, number>;
  log: GrantEntry[];
}

/** The parts of an agent whose change ends a grant. Name, version and the examples are not part of it. */
export function fingerprintAgent(agent: AgentFile): string {
  const basis = JSON.stringify({
    instructions: agent.instructions,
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
  id: string;
  channel: string;
  recipients: string[];
  dailyCap: number;
  endsAt: number;
  now: number;
}

/** A grant can only name people the agent asked to send to, and only up to its own daily limit. */
export function newGrant(agent: AgentFile, input: NewGrantInput): { ok: true; grant: Grant } | { ok: false; reason: string } {
  const asked = new Set(agent.sendsTo);
  const recipients = [...new Set(input.recipients.map((address) => address.trim().toLowerCase()))];
  if (!recipients.length) return { ok: false, reason: 'Name at least one person to send to.' };
  if (recipients.some((address) => !asked.has(address))) return { ok: false, reason: 'A grant can only name people the agent asked to send to.' };
  if (!Number.isInteger(input.dailyCap) || input.dailyCap < 1 || input.dailyCap > Math.min(GRANT_DAILY_MAX, agent.limits.sendsPerDay)) {
    return { ok: false, reason: `The daily count must be from 1 to ${Math.min(GRANT_DAILY_MAX, agent.limits.sendsPerDay)}.` };
  }
  if (input.endsAt <= input.now) return { ok: false, reason: 'The end date must be in the future.' };
  return {
    ok: true,
    grant: {
      id: input.id,
      agentId: agent.name,
      fingerprint: fingerprintAgent(agent),
      channel: input.channel,
      recipients,
      dailyCap: input.dailyCap,
      endsAt: input.endsAt,
      createdAt: input.now,
      days: {},
      log: [],
    },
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
  /** Private data is in the conversation. */
  private: boolean;
  /** Words someone else wrote are in the conversation. */
  untrusted: boolean;
  /** The agent is paused. */
  paused: boolean;
}

/** Each check in order. The first that fails names the reason, and the send asks the person. */
export function checkGrant(grant: Grant | undefined, request: GrantRequest): GrantCheck {
  if (!grant) return no('No one has agreed that this agent may send.');
  if (grant.revokedAt !== undefined) return no('The agreement was taken back.');
  if (request.paused) return no('The agent is paused.');
  if (request.now >= grant.endsAt) return no('The agreement has ended.');
  if (grant.fingerprint !== request.fingerprint) return no('The agent has changed since the agreement, so it needs agreeing again.');
  if (grant.channel !== request.channel) return no('This would go by a different channel than the one agreed.');
  if (request.private) return no('This conversation holds your private data, so it asks.');
  if (request.untrusted) return no('This conversation has read words someone else wrote, so it asks.');
  if (!request.recipients.length) return no('No recipient is named.');
  const allowed = new Set(grant.recipients);
  if (request.recipients.some((address) => !allowed.has(address.toLowerCase()))) return no('A recipient is not on the list you agreed.');
  const sentToday = grant.days[request.dayKey] ?? 0;
  if (sentToday + request.recipients.length > grant.dailyCap) return no(`The daily count of ${grant.dailyCap} is used up for today.`);
  return { covers: true };
}

const no = (why: string): GrantCheck => ({ covers: false, why });

/** Counts one send that went out under the grant, and writes it in the log. Pure: returns a new grant. */
export function recordGrantSend(grant: Grant, send: { now: number; dayKey: string; recipients: string[]; ref: string }): Grant {
  const count = (grant.days[send.dayKey] ?? 0) + send.recipients.length;
  const entries = send.recipients.map((to) => ({ at: send.now, to, ref: send.ref, undo: 'Cannot be unsent once it has gone; a follow-up can be sent instead.' }));
  return {
    ...grant,
    days: { ...grant.days, [send.dayKey]: count },
    log: [...grant.log, ...entries].slice(-GRANT_LOG_MAX),
  };
}

/** One press takes the grant back: nothing is sent under it after this. */
export function revokeGrant(grant: Grant, now: number): Grant {
  return grant.revokedAt === undefined ? { ...grant, revokedAt: now } : grant;
}

/** The grants of one agent, kept beside its file. A missing or unreadable file means none: nothing is allowed by default. */
function grantsFile(ticId: string, agentName: string): string {
  const safe = agentName.replace(/[^a-z0-9_-]/gi, '_').slice(0, 80) || 'agent';
  return path.join(ticFolder(ticId), 'agents', `${safe}.grants.json`);
}

export async function loadGrants(ticId: string, agentName: string): Promise<Grant[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(grantsFile(ticId, agentName), 'utf8'));
    return Array.isArray(parsed) ? (parsed as Grant[]) : [];
  } catch {
    return [];
  }
}

export async function saveGrants(ticId: string, agentName: string, grants: Grant[]): Promise<void> {
  await mkdir(path.dirname(grantsFile(ticId, agentName)), { recursive: true });
  await writeFileAtomic(grantsFile(ticId, agentName), `${JSON.stringify(grants, null, 2)}\n`);
}
