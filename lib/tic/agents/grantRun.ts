/**
 * The grant gate for one tool call, computed in code. A Tic with an agent may send by its own scheduled runs only, and
 * only where a grant covers the exact send. The count is taken before the send and given back only when the send
 * certainly did not leave (NotSentError). A Tic without an agent is unchanged.
 */
import { listTics, ticFolder } from '../store';
import type { ToolOutcome } from '../tool';
import type { ActionKind } from '../policy';
import type { TicProfile } from '../types';
import { type AgentFile } from './agentFile';
import { checkGrant, loadGrants, reserveSend, settleSend, type Grant, type GrantCheck } from './grants';
import { grantFingerprint, isAgentRun } from './scope';
import { grantableSend } from './sendScope';
import { toRecipients } from '../connectors/recipients';
import { currentOccurrence } from './occurrence';
import { claimSend, sendKeyOf, settleClaim } from './sendLedger';
import { UnreadableRecord } from './atomicJson';
import { setAgentPausedWith } from './failurePause';

/** The channel every agreed send uses. A grant names it, and a send by another channel asks. */
export const GRANT_CHANNEL = 'email';

export interface SendAction {
  tool: string;
  kind: ActionKind;
  toOwner?: boolean;
  once?: boolean;
}

export const dayKeyOf = (now: number): string => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));

async function agentOf(ticId: string): Promise<{ tic: TicProfile; agent: AgentFile } | null> {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic?.agent) return null;
  const spec: Partial<NonNullable<TicProfile['agent']>> = { ...tic.agent };
  delete spec.paused;
  return { tic, agent: { name: tic.name, ...spec } as AgentFile };
}

/** The verdict the policy needs for one send, from code only. Used by the decision and again, locked, before the send. */
export async function grantCheckFor(ticId: string, action: SendAction, input: Record<string, unknown>, facts: { private: boolean; untrusted: boolean }, via: string, now = Date.now()): Promise<{ check: GrantCheck; grant?: Grant }> {
  if (action.kind !== 'send') return { check: { covers: false, why: 'Only a send can be agreed in advance.' } };
  if (via !== 'routine') return { check: { covers: false, why: 'An agreed send runs only from the agent’s own schedule.' } };
  // Not a scheduled run (a goal, a message, a run by hand): the agreement does not cover it, so the person is asked.
  if (currentOccurrence() === undefined) return { check: { covers: false, why: 'Only a scheduled run of the agent can use an agreement.' } };
  const found = await agentOf(ticId);
  if (!found) return { check: { covers: false, why: 'No agent is set up for this Tic.' } };
  // A routine of this Tic that is not the agent’s own is not covered, whatever its instructions.
  if (!isAgentRun(ticId, found.tic.agent ?? { starts: [] })) return { check: { covers: false, why: 'This run is not one of the agent’s own schedules.' } };
  const scope = grantableSend(action, input, ticFolder(ticId));
  if (!scope.ok) return { check: { covers: false, why: scope.why } };
  const grants = (await loadGrants(ticId)).filter((grant) => grant.revokedAt === undefined);
  const grant = grants[grants.length - 1];
  const check = checkGrant(grant, {
    agentId: ticId,
    fingerprint: await grantFingerprint(ticId, found.agent, found.tic.about ?? ''),
    channel: GRANT_CHANNEL,
    recipients: toRecipients(input) ?? [],
    now,
    dayKey: dayKeyOf(now),
    private: facts.private,
    untrusted: facts.untrusted,
    paused: found.tic.agent?.paused === true,
  });
  return { check, ...(grant ? { grant } : {}) };
}

/**
 * Runs one tool call. For a send by a Tic that has an agent, the count is taken under the lock before the send, and it is
 * refused if no grant covers it. Other calls, and sends the person approved, run unchanged.
 */
export async function runCountingSend(ticId: string, action: SendAction, input: Record<string, unknown>, facts: { private: boolean; untrusted: boolean }, via: string, run: () => Promise<ToolOutcome>, lifted = false): Promise<ToolOutcome> {
  // Only a send that an agreed grant lifted from its question is counted. A send the person approved, a routine's approval, and a message to the person run uncounted.
  if (!lifted) return run();
  const found = action.kind === 'send' ? await agentOf(ticId) : null;
  if (!found) return run();
  const decided = await grantCheckFor(ticId, action, input, facts, via);
  if (!decided.grant) return { text: `Not sent: ${decided.check.covers ? 'no grant' : decided.check.why}`, failed: true };
  const grant = decided.grant;
  const ref = typeof input.subject === 'string' ? input.subject.slice(0, 80) : action.tool;
  // A send belongs to the scheduled occurrence it was made in. Same send, same occurrence: never twice. Next occurrence: allowed.
  const occurrence = currentOccurrence();
  if (occurrence === undefined) return { text: 'Not sent: it is not part of a scheduled run.', failed: true };
  const recipientsNow = toRecipients(input) ?? [];
  const key = sendKeyOf(occurrence, recipientsNow, typeof input.subject === 'string' ? input.subject : '', typeof input.body === 'string' ? input.body : '');
  let claim: Awaited<ReturnType<typeof claimSend>>;
  try {
    claim = await claimSend(ticId, occurrence, key);
  } catch (error) {
    if (error instanceof UnreadableRecord) await setAgentPausedWith(ticId, 'Paused: the record of sends cannot be read, so nothing was sent. Check the agent’s files, then resume it.');
    return { text: 'Not sent: the record of sends cannot be read.', failed: true };
  }
  // Not a failure: the same send already went out (or may have) in this run, so the run carries on without it.
  if (!claim.ok) return { text: `Not sent: ${claim.why}.` };
  const reserved = await reserveSend(ticId, grant.id, {
    agentId: ticId,
    // The current agent, not the grant's stored copy: a change since the agreement must be seen here.
    fingerprint: await grantFingerprint(ticId, found.agent, found.tic.about ?? ''),
    channel: GRANT_CHANNEL,
    recipients: toRecipients(input) ?? [],
    now: Date.now(),
    dayKey: dayKeyOf(Date.now()),
    private: facts.private,
    untrusted: facts.untrusted,
    paused: found.tic.agent?.paused === true,
    ref,
  });
  if (!reserved.ok) {
    await settleClaim(ticId, occurrence, key, 'not sent');
    return { text: `Not sent: ${reserved.why}`, failed: true };
  }
  try {
    const outcome = await run();
    // Only a send that certainly did not leave gives its count back. A failure that is unclear keeps it.
    const status = outcome.notSent ? 'not sent' : outcome.failed ? 'unknown' : 'sent';
    await settleSend(ticId, grant.id, reserved.reservation, status);
    await settleClaim(ticId, occurrence, key, status);
    return outcome;
  } catch (error) {
    await settleSend(ticId, grant.id, reserved.reservation, 'unknown');
    await settleClaim(ticId, occurrence, key, 'unknown');
    throw error;
  }
}
