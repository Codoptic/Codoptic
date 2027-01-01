/**
 * The visitor's address, for the per-address limits. The tunnel's Worker passes the address it was given at the edge in its own
 * header, and sends with it a proof made with a secret only the Worker and this Mac hold. The proof is what makes the header
 * trusted: without it (or with a wrong one), a header is the client's word and is ignored. A Worker that does not send the
 * new header (the one deployed today) leaves the edge header in charge, as before.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type http from 'node:http';

export const VISITOR_HEADER = 'x-codoptic-visitor';
export const VISITOR_PROOF_HEADER = 'x-codoptic-visitor-proof';
const ADDRESS = /^[0-9A-Fa-f:.]{2,64}$/;

const digest = (text: string) => createHash('sha256').update(text).digest();

/** The visitor's address as the gateway and the share side count it. */
export function visitorAddress(req: Pick<http.IncomingMessage, 'headers'>, secret: string | undefined = process.env.CODOPTIC_VISITOR_SECRET): string {
  const fromEdge = String(req.headers['cf-connecting-ip'] ?? 'unknown');
  const passed = req.headers[VISITOR_HEADER];
  const proof = req.headers[VISITOR_PROOF_HEADER];
  if (!secret || typeof passed !== 'string' || typeof proof !== 'string') return fromEdge;
  const proven = timingSafeEqual(digest(proof), digest(secret));
  return proven && ADDRESS.test(passed) ? passed : fromEdge;
}
