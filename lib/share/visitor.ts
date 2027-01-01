/**
 * The visitor's address, for the per-address limits. The tunnel's Worker passes the address it was given at the edge in its own
 * header, and sends with it a proof made with a secret only the Worker and this Mac hold. The proof is what makes the header
 * trusted: without it (or with a wrong one), a header is the client's word and is ignored. A Worker that does not send the
 * new header (the one deployed today) leaves the edge header in charge, as before.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import { stateDir } from '@/lib/speech/paths';

export const VISITOR_HEADER = 'x-codoptic-visitor';
export const VISITOR_PROOF_HEADER = 'x-codoptic-visitor-proof';
const ADDRESS = /^[0-9A-Fa-f:.]{2,64}$/;

const digest = (text: string) => createHash('sha256').update(text).digest();

/**
 * The proof the Worker sends with the visitor's address. It lives only in the site's own record on this Mac (remote/secrets.json,
 * 0600, written by scripts/remote/setup-cloudflare.mjs, which gives the same value to the Worker as a secret). No environment variable.
 */
export function visitorProofSecret(): string | undefined {
  try {
    const record = JSON.parse(readFileSync(path.join(stateDir(), 'remote', 'secrets.json'), 'utf8')) as { visitorProof?: unknown };
    return typeof record.visitorProof === 'string' && record.visitorProof.length >= 32 ? record.visitorProof : undefined;
  } catch {
    return undefined;
  }
}

/** The visitor's address as the gateway and the share side count it. The secret is passed in; no default reads the Mac's record. */
export function visitorAddress(req: Pick<http.IncomingMessage, 'headers'>, secret: string | undefined): string {
  const fromEdge = String(req.headers['cf-connecting-ip'] ?? 'unknown');
  const passed = req.headers[VISITOR_HEADER];
  const proof = req.headers[VISITOR_PROOF_HEADER];
  if (!secret || typeof passed !== 'string' || typeof proof !== 'string') return fromEdge;
  const proven = timingSafeEqual(digest(proof), digest(secret));
  return proven && ADDRESS.test(passed) ? passed : fromEdge;
}
