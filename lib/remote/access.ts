import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { processShared } from '@/lib/processShared';
import { readRemote, updateRemote, type Phone } from './store';

/**
 * Who a phone is. A phone is paired once with a link that works once, for ten minutes, and then signs in with a passkey
 * (Face ID, fingerprint or screen lock). Sessions, links and challenges are kept in memory only and as hashes, so a restart
 * signs every phone out and no file holds anything that opens the door.
 */

export const PAIRING_MS = 10 * 60_000;
export const SESSION_IDLE_MS = 30 * 60_000;
export const SESSION_MAX_MS = 12 * 60 * 60_000;
const CHALLENGE_MS = 3 * 60_000;
/** A confirmed request is acted on at once, so its confirmation is short-lived. */
const CONFIRMED_MS = 60_000;
const MAX_PHONES = 10;
const MAX_SESSIONS = 50;

interface Session { phoneId: string; createdAt: number; seenAt: number; confirmed: Map<string, number> }
interface Challenge { value: string; purpose: string; until: number }
interface AccessState {
  pairing: { hash: string; until: number } | null;
  sessions: Map<string, Session>;
  challenges: Map<string, Challenge>;
  attempts: Map<string, number[]>;
}
const state = processShared<AccessState>('remote.access', () => ({ pairing: null, sessions: new Map(), challenges: new Map(), attempts: new Map() }));

export interface Site { origin: string; host: string }
export class AccessError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** At most `most` tries in a minute for `who`. Counted before anything is checked, so a wrong guess costs a try. */
export function takeAttempt(who: string, most: number, now = Date.now()): boolean {
  const recent = (state.attempts.get(who) ?? []).filter((at) => now - at < 60_000);
  if (recent.length >= most) return false;
  recent.push(now);
  state.attempts.delete(who);
  state.attempts.set(who, recent);
  if (state.attempts.size > 1_000) state.attempts.delete(state.attempts.keys().next().value as string);
  return true;
}

/** A new link replaces the one before it. */
export function openPairing(now = Date.now()): { code: string; expiresAt: number } {
  const code = randomBytes(32).toString('base64url');
  state.pairing = { hash: hash(code), until: now + PAIRING_MS };
  return { code, expiresAt: state.pairing.until };
}

export const closePairing = (): void => { state.pairing = null; };
export const pairingUntil = (now = Date.now()): number | null => (state.pairing && state.pairing.until > now ? state.pairing.until : null);

function checkPairing(code: string): void {
  if (!state.pairing || state.pairing.until <= Date.now() || !same(state.pairing.hash, hash(code)))
    throw new AccessError(403, 'pairing_closed', 'This link has been used or has expired. Make a new one in Codoptic on your Mac: Settings, then Phone.');
}

function newChallenge(purpose: string): { id: string; value: string } {
  const now = Date.now();
  for (const [id, item] of state.challenges) if (item.until <= now) state.challenges.delete(id);
  while (state.challenges.size >= 5_000) state.challenges.delete(state.challenges.keys().next().value as string);
  const [id, value] = [randomBytes(16).toString('base64url'), randomBytes(32).toString('base64url')];
  state.challenges.set(id, { value, purpose, until: now + CHALLENGE_MS });
  return { id, value };
}

/** A challenge answers once, and only for what it was made for. */
function takeChallenge(id: string, purpose: string): string {
  const item = state.challenges.get(id);
  state.challenges.delete(id);
  if (!item || item.until <= Date.now() || item.purpose !== purpose) throw new AccessError(400, 'try_again', 'That took too long. Try again.');
  return item.value;
}

export async function pairingOptions(site: Site, code: string) {
  checkPairing(code);
  const remote = await readRemote();
  if (remote.phones.length >= MAX_PHONES) throw new AccessError(409, 'too_many_phones', `Up to ${MAX_PHONES} phones can be paired. Remove one in Settings on your Mac first.`);
  const userId = remote.userId || (await updateRemote((current) => current.userId));
  const challenge = newChallenge(`pair:${hash(code)}`);
  const options = await generateRegistrationOptions({
    rpName: 'Codoptic',
    rpID: new URL(site.origin).hostname,
    userName: 'Codoptic on your Mac',
    userID: new Uint8Array(Buffer.from(userId, 'base64url')),
    challenge: new Uint8Array(Buffer.from(challenge.value, 'base64url')),
    attestationType: 'none',
    excludeCredentials: remote.phones.map((phone) => ({ id: phone.credentialId, transports: phone.transports as AuthenticatorTransport[] | undefined })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  return { challengeId: challenge.id, options };
}

export async function finishPairing(site: Site, input: { code: string; challengeId: string; name: string; response: RegistrationResponseJSON }): Promise<{ token: string; phone: Phone }> {
  checkPairing(input.code);
  const expectedChallenge = takeChallenge(input.challengeId, `pair:${hash(input.code)}`);
  const result = await verifyRegistrationResponse({ response: input.response, expectedChallenge, expectedOrigin: site.origin, expectedRPID: new URL(site.origin).hostname, requireUserVerification: true }).catch(() => null);
  if (!result?.verified || !result.registrationInfo) throw new AccessError(400, 'passkey_refused', 'The passkey could not be checked. Try again.');
  // Checked again and closed before anything is saved: two phones racing for one link cannot both have it.
  checkPairing(input.code);
  closePairing();
  const { credential } = result.registrationInfo;
  const now = Date.now();
  const phone: Phone = {
    id: randomBytes(9).toString('base64url'),
    name: input.name.replace(/[\p{C}]/gu, '').trim().slice(0, 40) || 'Phone',
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    transports: credential.transports,
    createdAt: now,
    lastSeenAt: now,
  };
  await updateRemote((remote) => { remote.phones.push(phone); });
  return { token: openSession(phone.id), phone };
}

/** `confirming`: the waiting request this check is for. Without it, the check signs the phone in. */
export async function signInOptions(site: Site, confirming?: { token: string; request: string }) {
  const remote = await readRemote();
  const session = confirming && readSession(confirming.token);
  if (confirming && !session) throw new AccessError(401, 'locked', 'Unlock Codoptic first.');
  const challenge = newChallenge(confirming ? `confirm:${hash(confirming.token)}:${confirming.request}` : 'sign-in');
  const options = await generateAuthenticationOptions({
    rpID: new URL(site.origin).hostname,
    userVerification: 'required',
    challenge: new Uint8Array(Buffer.from(challenge.value, 'base64url')),
    // Signing in names no passkey: a stranger who opens the address learns nothing about the phones. A confirmation names this phone's.
    allowCredentials: session ? remote.phones.filter((phone) => phone.id === session.phoneId).map((phone) => ({ id: phone.credentialId, transports: phone.transports as AuthenticatorTransport[] | undefined })) : [],
  });
  return { challengeId: challenge.id, options };
}

export async function finishSignIn(site: Site, input: { challengeId: string; response: AuthenticationResponseJSON; confirming?: { token: string; request: string } }): Promise<{ token: string }> {
  const { confirming } = input;
  const expectedChallenge = takeChallenge(input.challengeId, confirming ? `confirm:${hash(confirming.token)}:${confirming.request}` : 'sign-in');
  const phone = (await readRemote()).phones.find((item) => item.credentialId === input.response.id);
  const session = confirming && readSession(confirming.token);
  if (!phone || (confirming && session?.phoneId !== phone.id)) throw new AccessError(403, 'unknown_phone', 'This phone is not paired with your Mac, or was removed. Pair it again from Settings on your Mac.');
  const result = await verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge,
    expectedOrigin: site.origin,
    expectedRPID: new URL(site.origin).hostname,
    requireUserVerification: true,
    credential: { id: phone.credentialId, publicKey: new Uint8Array(Buffer.from(phone.publicKey, 'base64url')), counter: phone.counter, transports: phone.transports as AuthenticatorTransport[] | undefined },
  }).catch(() => null);
  if (!result?.verified) throw new AccessError(403, 'passkey_refused', 'The passkey could not be checked. Try again.');
  // Removed while it was signing in: the removal wins.
  const known = await updateRemote((remote) => {
    const current = remote.phones.find((item) => item.id === phone.id);
    if (current) Object.assign(current, { counter: result.authenticationInfo.newCounter, lastSeenAt: Date.now() });
    return Boolean(current);
  });
  if (!known) throw new AccessError(403, 'unknown_phone', 'This phone was removed on your Mac.');
  if (confirming && session) {
    session.confirmed.set(confirming.request, Date.now() + CONFIRMED_MS);
    return { token: confirming.token };
  }
  return { token: openSession(phone.id) };
}

function openSession(phoneId: string): string {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  while (state.sessions.size >= MAX_SESSIONS) state.sessions.delete(state.sessions.keys().next().value as string);
  state.sessions.set(hash(token), { phoneId, createdAt: now, seenAt: now, confirmed: new Map() });
  return token;
}

/** The session a cookie names, or null when it is over. `active`: the person did something, so the idle clock starts again. */
export function readSession(token: string, active = false, now = Date.now()): Session | null {
  if (!token) return null;
  const key = hash(token);
  const session = state.sessions.get(key);
  if (!session) return null;
  if (now - session.seenAt > SESSION_IDLE_MS || now - session.createdAt > SESSION_MAX_MS) {
    state.sessions.delete(key);
    return null;
  }
  if (active) session.seenAt = now;
  return session;
}

/** The requests confirmed with the passkey in this session. Each counts once. */
export function takeConfirmed(token: string, request: string, now = Date.now()): boolean {
  const session = readSession(token);
  const until = session?.confirmed.get(request) ?? 0;
  session?.confirmed.delete(request);
  return until > now;
}

export function endSession(token: string): void {
  state.sessions.delete(hash(token));
}

export function endSessionsOf(phoneId?: string): void {
  for (const [key, session] of state.sessions) if (!phoneId || session.phoneId === phoneId) state.sessions.delete(key);
}

export async function removePhone(id: string): Promise<boolean> {
  const removed = await updateRemote((remote) => {
    const before = remote.phones.length;
    remote.phones = remote.phones.filter((phone) => phone.id !== id);
    return remote.phones.length < before;
  });
  endSessionsOf(id);
  return removed;
}

/** Test hook. */
export function resetAccess(): void {
  state.pairing = null;
  state.sessions.clear();
  state.challenges.clear();
  state.attempts.clear();
}
