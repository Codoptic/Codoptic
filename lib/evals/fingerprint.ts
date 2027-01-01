import { createHash } from 'node:crypto';

/**
 * The fingerprint of a version's text: SHA-256 of its exact bytes. One changed character gives a new fingerprint, so a result
 * is never reused for a text it did not run on. Shared by the Try-it comparison and the improve-by-number loop.
 */
export function fingerprintOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The short form shown on screen. The full fingerprint is what is stored and compared. */
export const shortFingerprint = (full: string): string => full.slice(0, 12);
